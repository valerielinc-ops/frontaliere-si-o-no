import { AssistedApplicationExitQuestion } from '@/components/community/AssistedApplicationExitQuestion';
import { JOB_META_LABELS, jobMetaLocale } from '@/services/jobMetaLabels';
import { renderJobDescriptionContent } from '@/build-plugins/shared/jobDescriptionContent';
import { useConciergeProposalAction } from '@/hooks/useConciergeProposalAction';
import { conciergeServiceHref } from '@/services/applicationConciergeNavigation';
import { CANDIDATE_PROPOSAL_ANCHOR, candidateProposalIdFromSearch } from '../../functions/src/candidateProposalLink.js';
import { resolveReportedPostingDate } from '../../scripts/lib/job-posting-date.mjs';
import { LONG_ONLINE_DAYS, NEW_DECLARED_MAX_DAYS } from '@/services/jobAge';
import { jobDisplayTitle, jobSearchTitleText, localizedJobDisplayTitle } from '../../scripts/lib/job-title-identity.mjs';
import { resolveRolloutPostingDate } from '../../scripts/lib/job-posting-date-rollout.mjs';
import { buildSwissCityMapHref as buildSwissCityMapRoute } from '@/services/jobMapRoutes';
import { hasActiveSalarySearchIntent } from '../../services/jobSearchIntent';
import { getJobSearchRoleTokens, matchesJobOccupation } from '../../services/jobSearchRelevance';
import { jobDescriptionPreview } from '@/services/jobs/descriptionPreview';
/**
 * JobBoard — Ticino job board for cross-border workers
 *
 * - Listing: latest crawled jobs, 10 per page + pagination.
 * - Detail: dedicated SEO-friendly page per job (slug route), with sidebar widgets and related jobs.
 */

import { updateJobBoardListingMetadata } from '@/services/seo/jobBoardListingMetadata';
import { staticHubAnswer, staticHubHead } from '@/services/staticHubAnswer';
import { applyCanonicalHref, clearSpaNoindex } from '@/services/seo/staticHeadAuthority';
import {
  INITIAL_LARGEST_CONTENTFUL_PAINT_TIMEOUT_MS,
  shouldWaitForJobBoardLcp,
  waitForInitialPaintOpportunity,
} from '@/services/initialPaintBootstrap';
import {
 copyListingIdentityProof,
 hasReliableListingIdentity,
 isForeignLocation,
 isListingInventoryJob,
 normalizeListingIdentity,
} from '@/services/jobBoardInventory';
import React, { startTransition, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, Suspense } from 'react';
import { useSyncExternalStore } from 'react';
import { useLinkedInReturnRecovery } from '@/hooks/useLinkedInReturnRecovery';
import { LinkedInReturnEmailHint } from '@/components/community/LinkedInReturnEmailHint';
import { lazyRetry } from '@/services/lazyRetry';
import { resilientImport } from '@/services/resilientImport';
import { cdnDataUrl } from '@/services/cdnDataBase';
import { cdnImageUrl } from '@/services/cdnImageBase';
import {
 jobActionLabel,
 resolveJobActionDestination,
 resolveJobApplicationUrl,
} from '@/services/jobApplicationDestination';
import { CompanyDossierCard } from '@/components/community/CompanyDossierCard';
import { JobPreApplyChecklist, type ATSApplicationFormSnapshot } from '@/components/community/JobPreApplyChecklist';
import { preloadSumUpPaymentWidget } from '@/components/community/preloadSumUpPaymentWidget';
import PasteLinkCallout from '@/components/community/PasteLinkCallout';
import {
 isSpontaneousJob, spontaneousCheckoutErrorKey, spontaneousCheckoutFields, useSpontaneousApplicationsEnabled,
} from '@/services/spontaneousApplications';
import type { CantonJobsData, CityJobsData, SwissBubbleMapCopy } from '@/components/community/SwissBubbleMap';
import { JobDetailLinkedInPeopleButton } from '@/components/community/JobDetailPresentation';
import { JobDetailBreadcrumbs } from '@/components/community/JobDetailBreadcrumbs';
import { openJobAlertForm, requestJobAlertOpen } from '@/services/jobAlertOpenSignal';
import { JobCvFitMatcher } from '@/components/community/JobCvFitMatcher';
import { DOWNLOAD_BILINGUAL_CV_URL } from '@/services/functionsBase';
import { baseCompanySlug, rawCompanySlug } from '@/build-plugins/shared/companyProfileSlug.mjs';
import { firstParsableMs } from '@/build-plugins/shared/firstParsableDate';
import { parseJsonResponse } from '@/services/jsonResponseParser';
const JobAlertForm = lazyRetry(() => import('@/components/community/JobAlertForm'));
const SwissBubbleMap = lazyRetry(() => import('@/components/community/SwissBubbleMap').then((module) => ({ default: module.SwissBubbleMap })));
const JobAlertStickyBanner = lazyRetry(() => import('@/components/community/JobAlertStickyBanner'));
const JobAlertEndCard = lazyRetry(() => import('@/components/community/JobAlertEndCard'));
const JobDetailAlertPrompt = lazyRetry(() => import('@/components/community/JobDetailAlertPrompt'));
const JobViewersActivityPrompt = lazyRetry(() => import('@/components/community/JobViewersActivityPrompt'));
const JobDetailJobAlertButton = lazyRetry(() => import('@/components/community/JobDetailJobAlertButton'));
// The inline action arrives with the detail; its registration modal loads on click.
import CompanyFollowCta, { CompanyFollowPopup } from '@/components/community/CompanyFollowCta';
// Eager, and tiny: a placeholder that arrives with its own chunk reserves nothing.
import CompanyFollowPlaceholder from '@/components/community/CompanyFollowPlaceholder';
const JobMatchAlertCta = lazyRetry(() => import('@/components/community/JobMatchAlertCta'));
const JobBoardFilterAlertCta = lazyRetry(() => import('@/components/community/JobBoardFilterAlertCta'));
import type { JobBoardFilterAlertHandoff } from '@/components/community/JobBoardFilterAlertCta';
const AssistedApplicationOffer = lazyRetry(() => import('@/components/community/AssistedApplicationOffer'));
const SpontaneousChannelsSection = lazyRetry(() => import('@/components/community/SpontaneousChannelsSection'));
const CandidateProposalJobPanel = lazyRetry(() => import('@/components/community/CandidateProposalJobPanel'));
const SumUpPaymentSheet = lazyRetry(() => import('@/components/community/SumUpPaymentWidget').then((module) => ({ default: module.SumUpPaymentSheet })));
import AssistedApplicationPaymentChoice, { useAssistedApplicationPaymentPrices } from '@/components/community/AssistedApplicationPaymentChoice';
const AssistedApplicationCardPanel = lazyRetry(() => import('@/components/community/AssistedApplicationCardPanel'));
const RewardedApplicationOffer = lazyRetry(() => import('@/components/community/RewardedApplicationOffer'));
import type { RewardedDirectHandoffOutcome, RewardedOfferUnavailableInfo } from '@/components/community/RewardedApplicationOffer';
const AssistedApplicationUpload = lazyRetry(() => import('@/components/community/AssistedApplicationUpload'));
const AssistedApplicationReview = lazyRetry(() => import('@/components/community/AssistedApplicationReview'));
const SavedJobsAlertNudge = lazyRetry(() => import('@/components/community/SavedJobsAlertNudge'));
const JobAlertAuthPromptModal = lazyRetry(() => import('@/components/community/JobAlertAuthPromptModal'));
const ArticleRailAdStack = lazyRetry(() => import('@/components/shared/ArticleRailAdStack'));
const PartnerRecommendations = lazyRetry(() => import('@/components/shared/PartnerRecommendations'));
import { reportCaughtError } from '@/services/errorReporter';
import { readBestEffortLocalStorage, writeBestEffortLocalStorage } from '@/services/storageAvailability';
import { trackJobView } from '@/services/jobViewsService';
import { createPublisherApplyEventId, trackPublisherJobView, trackPublisherApplyClick } from '@/services/publisherAnalyticsService';
import PublisherApplyForm from '@/components/community/PublisherApplyForm';
import { renderPublisherMarkdown } from '@/services/publisherMarkdown';
import { useRailGridCollapse, RAIL_GRID_CLASS_X, RAIL_ASIDE_CLASS_X } from '@/components/shared/useRailGridCollapse';
import {
 fetchAllJobs,
 fetchJobDetailData,
 fetchJobsForCanton,
 getDefaultCantonForVisit,
 scopeJobsToCanton,
 AGGREGATE_CANTON_CODE,
} from '@/services/jobsService';
import { normalizeSearchText, buildStemmedHaystack, stemSearchToken } from '@/services/textUtils';
import { professionSynonymText } from '@/services/professionSynonyms';
import { findJobSearchCorrection } from '@/services/jobSearchTypo';
import JobListingHints from '@/components/community/JobListingHints';
import { groupIdenticalListings } from '@/services/jobListGrouping';
import { jobSectorFamily, jobSectorFamilyLabel, jobSectorOptions } from '@/services/jobSectorFamily';
import { jobListUrlParams, parseJobListSearchQuery, readJobListUrlState, sortJobList, type JobListSort } from '@/services/jobListUrlState';
import {
 addJobSearchLocationTokens,
 addJobBoardAutocompleteSuggestions,
 collectJobSearchLocationTokens,
 deriveJobBoardOccupationTerms,
 deriveJobBoardAutocompleteSuggestions,
 offerBoundedRankedCandidate,
 rankedCandidateValues,
 scheduleFrameBudgetedScan,
 shouldRearmCancelledFetchAttempt,
 type RankedCandidate,
} from '@/services/jobBoardSearchPipeline';
import { cantonSearchTokens, CANTON_CODES, expandCantonGroup, getCantonLabel } from '@/services/cantonList';
import { areNeighbouringCantons } from '@/services/cantonNeighbors';
import { parseQueryPlace } from '@/services/jobSearchPlaces';
import {
  loadSavedJobs,
  deriveSavedJobsAlertCriteria,
  loadNudgeState,
  saveNudgeState,
  shouldShowSavedJobsNudge,
  recordNudgeDismissed,
  recordNudgeAccepted,
  SAVED_JOBS_CHANGED_EVENT,
  SAVED_JOBS_NUDGE_THRESHOLD,
  type SavedJobEntry,
} from '@/services/savedJobsService';
import type { SaveJobSurface } from '@/services/pendingSaveJob';
import {
  consumePendingSavedFilter,
  isSavePromptOpen,
  openSavePrompt,
  peekPendingSave,
  requestJobSave,
  requestSavedFilterSignIn,
  subscribeSavePrompt,
  toSaveableJob,
} from '@/services/jobSaveGate';
import JobSaveButton from '@/components/community/JobSaveButton';
import {
 BEHAVIOR_DATA_CHANGED_EVENT,
 type BehaviorData,
 getBehaviorData,
 readBehaviorAndMarkVisit,
 trackJobViewBehavior,
 trackSearch as trackSearchBehavior,
 trackFilterUsage,
} from '@/services/behaviorTracker';
import { compareApplicationIntentJobKeys } from '@/services/applicationIntentRanking.mjs';
import {
 computePersonalScore,
 createPersonalScorer,
 schedulePersonalJobScores,
 type PersonalScore,
 reuseIfSameOrder,
 NO_PERSONAL_SCORE,
 getTrendingByLocation,
 computeTrendingBoost,
 SURVEY_SECTOR_TO_CATEGORY,
} from '@/services/personalizationScoring';
import { type JobMatchProfileData, loadJobMatchProfile, mergeNewsletterSignals } from '@/services/jobMatchProfile';
import NewJobsCounter from '@/components/community/NewJobsCounter';
import ResumeJobSearch from '@/components/community/ResumeJobSearch';
import {
 canOpenJobBoardAlertOnRoute,
 createJobBoardNewJobsImpressionGate,
 isJobBoardNewSinceVisit,
 hasJobBoardAlertOpenRequest,
} from '@/services/jobBoardNewJobs';
import {
 createJobBoardReturnVisitSnapshotStore,
 readOrCaptureJobBoardReturnVisitSnapshot,
} from '@/services/jobBoardReturnVisitSnapshot';
import {
 areJobBoardSearchResumesEqual,
 buildJobBoardSearchResume,
 clearJobBoardSearchResume,
 getJobBoardSearchResumeStorage,
 hasUsefulJobBoardSearchResume,
 readJobBoardSearchResume,
 shouldOfferJobBoardSearchResume,
 writeJobBoardSearchResume,
 type JobBoardSearchResume,
} from '@/services/jobBoardSearchResume';
import { normalizeJobAlertLocationValue } from '@/services/jobAlertLocations';
import TrendingSection, { selectRecommendationJobs } from '@/components/community/TrendingSection';
import JobBoardResultsLoader from '@/components/community/JobBoardResultsLoader';
import EmployerHubCta from '@/components/community/EmployerHubCta';
import { fetchEmployerHubCounts } from '@/hooks/useEmployerHub';
import PopularSearchChips from '@/components/community/PopularSearchChips';
import EmployerBrandHub from '@/components/jobs/EmployerBrandHub';
import { useEmployerBrand } from '@/hooks/useEmployerBrand';
import { EMPLOYER_BRAND_NAMES } from '@/services/employerBrandKeys';
// NOT a static `import … from '@/data/job-popularity.json'`: Rollup inlines a
// static JSON import into this chunk, which put 3.6 MB of a 4.1 MB JobBoard.js
// on the modulepreloaded critical path of /cerca-lavoro-ticino/ (#5001).
import { loadJobPopularity, EMPTY_JOB_POPULARITY } from '@/services/jobPopularityService';
import type { JobNetEstimate } from '@/services/jobNetEstimate';
import {
 ArrowLeft,
 ArrowUpRight,
 BellRing,
 BookOpen,
 Bookmark,
 Briefcase,
 Building2,
 Calculator,
 Calendar,
 CheckCircle2,
 ChevronDown,
 ChevronLeft,
 ChevronRight,
 ChevronsLeft,
 ChevronsRight,
 Clock,
 Banknote,
 Eye,
 Heart,
 Loader2,
 Mail,
 MapPin,
 Search,
 Shield,
 SlidersHorizontal,
 Sparkles,
 Star,
 ArrowRight,
 Tag,
 TrendingUp,
 UserCheck,
 Users,
 X,
} from 'lucide-react';
import { type Locale, useLocale, useTranslation, getCantonI18nParams } from '@/services/i18n';
import { loadBlogMeta } from '@/services/i18n';
import {
 Analytics,
 buildJobApplyAttributionParams,
 resolveAnalyticsCompanyHubKey,
 resolveAnalyticsJobIdentity,
} from '@/services/analytics';
import { recordApplicationIntent } from '@/services/applicationIntent';
import { deriveAnalyticsPageContext } from '@/services/analyticsPageContext';
// Type-only: jobAlertService itself is always dynamically imported below (code
// splitting) — this import is erased at build time, no bundle/runtime impact.
import type { JobAlert } from '@/services/jobAlertService';
import { fetchUserAlertsCached, invalidateUserAlertsCache } from '@/services/userAlertsCache';
import { suggestSimilarTerms } from '@/services/search/fuzzySearchSuggestions';
import { useJobCopyAttribution } from '@/hooks/useJobCopyAttribution';
import { useJobReadingIntent } from '@/hooks/useJobReadingIntent';
import { useSelectedJobChurnProbe } from '@/hooks/useSelectedJobChurnProbe';
import { canShowJobAlertPrompt, markJobAlertPromptShown, dismissJobAlertPrompt } from '@/services/jobAlertPromptPolicy';
import { wasNewsletterAutologinAttempted } from '@/services/newsletterAutologinSignal';
import { buildPath, parsePath, registerJobSlugMap, getJobMetaForSlug, ensureJobSlugEntriesLoaded, isJobSlugReady, preloadBlogData, JOB_BOARD_CANTON_AGGREGATE } from '@/services/router';
import type { BlogArticleId } from '@/services/router';
import { AGGREGATE_KEY, resolveJobCanton } from '@/build-plugins/shared/cantonSection';
import { resolveJobLinkCanton } from '@/build-plugins/shared/jobLinkCanton';
import { isKnownCityHub } from '@/build-plugins/cityJobsHub';
import { normalizeCitySlug } from '@/build-plugins/shared/cantonCities';
import { firstPageIndexFileName } from '@/build-plugins/shared/slimJobIndex';
import { TI_HUB_LATEST_JOBS_LIMIT } from '@/build-plugins/shared/tiHubLatestJobs';
import { buildJobTitleWithLocation, buildTitleWithBrand } from '@/build-plugins/shared/titleSuffix';
import type { JobInput } from '@/build-plugins/shared/jobPostingSchema';
import { isFullyRemoteListing } from '@/scripts/lib/jobposting-field-provenance.mjs';
import type { JobFaqPair } from '@/build-plugins/shared/jobPostingFaq';
import { getCantonDisplayName } from '@/build-plugins/shared/cantonDisplay';
import { salaryProvenanceSuffix } from '@/build-plugins/shared/salaryEstimateSuffix';
import { callNativeHistory } from '@/services/nativeHistoryCall';
import { useNavigation } from '@/services/NavigationContext';
import AdSenseBanner from '@/components/shared/AdSenseBanner';
import { resolveHouseAdImageSector, sanitizeHouseAdContextLabel, type HouseAdCreativeContext } from '@/services/houseAdContext';
import Callout from '@/components/shared/Callout';
import { SkeletonJobDetail, SkeletonJobBoard, SkeletonLine } from '@/components/shared/Skeletons';
import { StaticOfferLinks, StaticPageView, StaticSimilarOffers, useStaticPageFrame } from '@/components/shared/StaticPageFrame';
import { useHeldApplyTap } from '@/hooks/useHeldApplyTap';
import { dropHeldApplyTap, HELD_APPLY_MAX_MS, showBusy } from '@/services/heldApplyTap';
import { useExpiredJob, hasSeededExpiredData, seededJobMatchesSlug, type ExpiredJob } from '@/hooks/useExpiredJob';
import { readClusterSearchSeed } from '@/services/clusterSearchSeed';
import { useKillSwitches } from '@/hooks/useKillSwitches';
import JobExpiredView from '@/components/community/JobExpiredView';
import JobNetWidgetImpression from '@/components/community/JobNetWidgetImpression';
import { matchProfessionTitle } from '../../scripts/lib/profession-taxonomy.mjs';
import { expiredJobMatchesSlug } from '@/services/seededExpiredJob';
import JobOrphanView from '@/components/community/JobOrphanView';
import {
 JobDetailHeaderCard,
 JobDetailMetadataRow,
 JobDetailMetaPill,
 JOB_DETAIL_HEADER_CONTENT_CLASS,
 JOB_DETAIL_HEADER_COPY_CLASS,
 JOB_DETAIL_HEADER_LOGO_FRAME_CLASS,
 JOB_DETAIL_HEADER_LOGO_IMAGE_CLASS,
 JOB_DETAIL_HEADER_SUBTITLE_CLASS,
 JOB_DETAIL_HEADER_TITLE_CLASS,
} from '@/components/community/JobDetailPresentation';
import { AD_SLOTS, shouldPlaceInfeedAd } from '@/services/adsenseSlots';
import {
 INFEED_AD_EXPERIMENT_ID,
 isInfeedAdExperimentSurface,
 resolveInfeedAdVariant,
} from '@/services/adExperiment';
import type { InfeedAdVariant } from '@/services/adExperiment';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { eagerAuth, getAuthEmail, promptOneTap, renderGoogleButton, signInWithLinkedIn, markAuthJobGateDismissed, saveAuthJobContext } from '@/services/authService';
import { useLinkedInSignInAvailable, linkedInPendingClass } from '@/hooks/useLinkedInSignInAvailable';
import {
 parseJobDescription,
 type Block as JobDescBlock,
 type Inline as JobDescInline,
} from '@/build-plugins/shared/jobDescription/parser';
import { AUTHGATE_HEADLINE_EXPERIMENT_ID, useAuthGateHeadlineVariant } from '@/services/authGateExperiment';
import { currentJobGateAssignment, recordJobGateExposure, useJobGateExperiment } from '@/hooks/useJobGateExperiment';
import {
 JOBGATE_EXPERIMENT_ID,
 getJobGateSubscriberVariant,
} from '@/services/jobGateExperiment';
import { jobGateSkin } from '@/components/community/jobGateSkin';
import {
 ASSISTED_APPLICATION_PRICE_EUR_CENTS,
 OFFERWALL_FIRST_UNIFIED_TRIGGER,
 getAssistedApplicationSumUpResponseReason,
 shouldOfferPaidFallback,
 trackAssistedApplicationEvent,
 useAssistedApplicationBoardSingleScreen,
 useAssistedApplicationPaymentProvider,
 useAssistedApplicationLayoutVariant,
 useAssistedApplicationPriceVariant,
 useAssistedApplicationVariant,
 useOfferwallPaidFallback,
 type AssistedApplicationJobDetails,
 type AssistedApplicationCopyVariant,
 type AssistedApplicationLayoutVariant,
 type AssistedApplicationPriceVariant,
 type AssistedApplicationVariant,
} from '@/services/assistedApplicationExperiment';
import {
 clearLocalAssistedApplicationPaymentAttempt,
 markAssistedApplicationPaymentAttempt,
 resumeAssistedApplicationPayment,
} from '@/services/assistedApplicationPaymentRecovery';

import { hasTransientUserActivation, usesWebKitPopupPolicy, watchNewTabOpened } from '@/services/userActivation';
import { flushHandoffReceipts } from '@/services/rewardedHandoffLedger';
import {
 getRewardedApplicationAccessExpiresAt,
 REWARDED_APPLICATION_ACCESS_TTL_HOURS,
} from '@/services/rewardedApplicationAccess';
import { isAdsConsentGranted, onAdsConsentChange } from '@/services/adsConsent';
import { preloadRewardedWebAd } from '@/services/rewardedWebAd';
import { readOfferwallPageState, shouldOpenJobWithPageLoad, takeOfferwallResume } from '@/services/offerwallRecovery';
import { useNavExperiment } from '@/hooks/useNavExperiment';
import JobListEndAd from '@/components/community/JobListEndAd';
import { prepareJobListEndArm } from '@/services/jobListEndExperiment';
import { followsPublishedPage, opensJobsAsDocuments, type watchJobLink } from '@/services/navExperiment';
import {
 jobListReturnForDocument,
 jobPageExists,
 leaveForJobPage,
 markJobListReturnApplied,
 parkJobList,
 restoreScrollPosition,
 type JobListReturn,
 type JobListView,
} from '@/services/jobPageNavigation';
import {
 clearAssistedCheckoutAuthResume,
 consumeAssistedCheckoutAuthResume,
 readAssistedCheckoutAuthResume,
 saveAssistedCheckoutAuthResume,
 signInWithGoogleInPlace,
 type AssistedCheckoutResumeSource,
} from '@/services/assistedApplicationAuthResume';
import AssistedApplicationSignInButton from '@/components/community/AssistedApplicationSignInButton';
import {
 checkAssistedApplicationFit,
 createAssistedApplicationCheckout,
 restoreAssistedApplicationSession,
 getAssistedApplicationCheckoutErrorCode,
 isAssistedPaymentStartedResponse,
 shouldReplacePaymentWithFitVerdict,
 preloadAssistedApplicationAuth,
 warmAssistedApplicationCheckout,
 type AssistedApplicationCheckoutError,
 type AssistedApplicationCheckoutInput,
 type AssistedCheckoutInitiation,
 type AssistedApplicationCheckoutResult,
} from '@/services/assistedApplicationCheckout';
import { getAssistedPaymentResponseShape } from '@/services/assistedApplicationResponseShape';
import {
 createAssistedApplicationCardSetup,
 verifyAssistedApplicationCardSetup,
 useAssistedApplicationPayOnSubmission,
} from '@/services/assistedApplicationPayOnSubmission';
import { createCardSetupLookahead } from '@/services/assistedApplicationCardSetupLookahead';
import {
 ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
 getAssistedApplicationCardSetupErrorCode,
 payOnSubmissionBlockFor,
 type AssistedApplicationPaymentOption,
 type PayOnSubmissionBlock,
} from '@/services/assistedApplicationPaymentOptions';
import { readReviewToken } from '@/services/assistedApplicationReviewToken';
import { useNewsletterAutologinInFlight } from '@/hooks/useNewsletterAutologinInFlight';
import { useJobAlertEligibility } from '@/hooks/useJobAlertEligibility';
import {
 isMultiLocation,
 normalizeJobCategory,
 normalizeJobContract,
 declaredJobContract,
 type DeclaredContractType,
 resolveCompanyLogoUrl,
} from '@/services/jobDataNormalization';
import {
 sanitizeJobTitle,
 cleanCanonicalItems,
 slugifyJobPart,
 getSearchSlugPrefix,
 getJobBoardSectionSlug,
 buildSearchSlug,
 parseSearchSlugFilter,
 RELATED_SEARCH_STOPWORDS,
 extractRelatedTopicTokens,
 isValidRelatedSearchTerm,
 buildRelatedSearches,
 stripSearchQueryBoilerplate,
} from '@/services/relatedSearchClusters';
export { buildSearchSlug } from '@/services/relatedSearchClusters';
import {
 buildFallbackCanonicalContent,
 type CanonicalLocaleContent,
} from '@/services/jobs/canonicalFallback';
// Re-export for tests/consumers that imported the helper from this file
// (e.g. tests/jobboard-italian-lowercase-list-parsing.test.ts).
export { buildFallbackCanonicalContent } from '@/services/jobs/canonicalFallback';
import { handleCompanyLogoError, generateInitialsLogo } from '@/services/logoService';
import { loadJobDetailRuntime, useJobDetailRuntime } from '@/hooks/useJobDetailRuntime';
import { getJobSalaryContext } from '@/data/salaryData';
import {
 unifiedEmailConsentInput,
 upsertNewsletterSubscriber,
 upsertUnifiedEmailSubscriber,
} from '@/services/newsletterSubscribers';
import EmailInput, { validateEmailStrict } from '@/components/shared/EmailInput';
import EmailConsentCheckbox from '@/components/shared/EmailConsentCheckbox';
import { requestSlot, releaseSlot, POPUP_PRIORITY, canShowPromotionalPrompt } from '@/services/popupQueue';
import { isCrawlerVisitorAgent } from '@/functions/src/lib/returnVisit.js';
import { isLikelyBot } from '@/services/botPatterns';
import type { Article } from '@/data/blog-articles-data';
// Layer 2D — Internal linking: cross-feature SEO page builders (sidebar "Strumenti correlati").
import { buildCurrentWeekPath } from '@/build-plugins/weeklyEmployersData';
import { buildHubPath as buildJobMarketHubPath } from '@/build-plugins/jobMarketSnapshotData';
import { buildHealthPremiumsCantonPath } from '@/build-plugins/shared/healthPremiumsPaths';
import { formatJobLocation } from '../../scripts/lib/job-location-display.mjs';
import { isJobBoardSectionPathname } from '../../scripts/lib/jobBoardSections.mjs';
import JobBoardQuickFilterChips from './JobBoardQuickFilterChips';
import {
 buildJobCareVariantLandingModel,
 buildJobLocationLandingModel,
 buildJobLocationSectorLandingModel,
 buildJobLocationTypeLandingModel,
 buildJobNursesHubLandingModel,
 buildJobOfficialGazetteLandingModel,
 buildJobPartTimeLandingModel,
 buildJobSectorRegionLandingModel,
 buildJobTodayLandingModel,
 resolveEditorialJobLandingDescriptor,
} from '../../build-plugins/jobEditorialLanding';

// ─── Parameterized region defaults ────────────────────────────────────
// Central defaults for data fallbacks when job fields are missing.
// Change these when expanding beyond TI/GR.
// See scripts/lib/crawler-location-config.mjs for the crawler-side switch.
const DEFAULT_CANTON = 'TI';
const DEFAULT_CANTON_DISPLAY = 'Ticino';
const TARGET_CANTONS_ORDERED = ['TI', 'GR', 'VS'] as const;
const jobBoardReturnVisitSnapshotStore = createJobBoardReturnVisitSnapshotStore();
const jobBoardNewJobsImpressionGate = createJobBoardNewJobsImpressionGate();

function getJobBoardReturnVisitStorage(): Storage | null {
 if (typeof window === 'undefined') return null;
 try {
 return window.sessionStorage;
 } catch {
 return null;
 }
}

// Search-broaden floor: when a canton-scoped search yields FEWER than this many
// in-canton results, the cross-canton tier is merged in (appended) so the page
// shows a useful number of listings instead of a near-empty result set. Mirrors
// the documented "SPA may over-recover vs the static landing" intent — broadening
// never de-indexes a canonical page, it only fills the hydrated board.
const BROADEN_BELOW = 10;
const MAX_FALLBACK_RESULTS = 30;
// Rank boost applied to a broadened cross-canton job whose LOCATION matches a
// city named in the query (e.g. "…lausanne" → jobs physically in Lausanne sort
// above jobs that merely mention the city in their description). Large enough to
// dominate token-hit score so city-relevant listings lead the broadened tail.
const CITY_MATCH_BOOST = 1000;
function makeSearchBroadenKey(locale: Locale, query: string): string {
 return `${locale}\u001f${query}`;
}

// Memoized stemmed haystack for the broaden tiers (cross-canton / cross-locale).
// Those tiers scan the locale-wide unscoped pool (thousands of jobs) and used to
// rebuild `buildStemmedHaystack(...)` inline on EVERY render while a seeded
// 0-result landing broadens — the dominant cost behind the "expansion is slow to
// load" report. The haystack is a pure function of (job, locale), so cache it on
// a WeakMap (auto-evicts with the job object, no leak). Re-derived only when the
// locale changes, since the localized title/description differ per locale.
//
// Reference stability — WeakMap hit-rate analysis:
// The cache key is the job object reference. References are stable because
// `unscopedJobs` and `crossLocaleJobs` are React state populated once per
// session via one-shot guards (searchBroadenAttemptedQueries,
// companyBroadenFetchAttempted, crossLocaleFetchAttempted). React never
// recreates state values on re-render; the same JobListing objects live in
// state until unmount or an explicit setState call. Therefore:
//   • After the first scan (initial state set), every subsequent recompute of
//     crossCantonFallbackJobs / crossLocaleFallbackJobs (triggered by query /
//     filter / date-range changes) hits the cache — O(1) lookup, no rebuild.
//   • The only expected misses are (a) first scan after the pool loads
//     (cold-start, unavoidable) and (b) locale changes, where the localized
//     title/description differ so a fresh haystack is correct.
// The perf fix from PR #2062 does fire in the live render path.
const broadenHaystackCache = new WeakMap<JobListing, { locale: string; hay: string }>();
function getBroadenHaystack(job: JobListing, locale: string): string {
  const cached = broadenHaystackCache.get(job);
  if (cached && cached.locale === locale) return cached.hay;
  const description = job.descriptionByLocale?.[locale] ?? job.description;
  const localizedTitle = sanitizeJobTitle(job.titleByLocale?.[locale] ?? job.title);
  const synonyms = professionSynonymText(localizedTitle);
  const hay = buildStemmedHaystack(
    `${localizedTitle} ${job.company} ${job.location} ${job.contract} ${job.category} ${job.sector || ''} ${cantonSearchTokens(job.canton)} ${description || ''} ${synonyms}`,
  );
  broadenHaystackCache.set(job, { locale, hay });
  return hay;
}

// ── Job-alert CTA eligibility: shared getUserAlerts cache + shown-once guard ──
// (review PR #4338, bug G). The job-match-pill and job-board-filter CTAs each
// run an eligibility effect that fetches getUserAlerts(userId) to compute
// already-subscribed/quota-full. The board-filter effect depends on
// boardFilterAlertKeywordLabel, which falls back to the free-text search box —
// every debounced keystroke re-ran the whole effect, re-fetching Firestore and
// re-emitting the 'shown' impression event on every character typed. Caching
// the fetch per userId for the session (module state, not persisted — a fresh
// load always re-checks server-side) and gating the impression event behind a
// "once per surface per session" guard fixes both halves without changing what
// the user sees. Applied to BOTH sibling CTAs (job_match_pill, job_board_filters)
// since they share the identical construct; NOT applied to job_detail_prompt's
// own getUserAlerts read/shown-event (line ~3008/3046 below) — that effect is
// keyed on selectedJob?.id and fires once per DISTINCT job navigation, a
// genuinely new impression each time, not a re-fire of the same one. A
// session-wide once-guard there would silently suppress real per-job
// impressions, an actual regression beyond this bug's scope — left untouched.
// The cache itself moved to services/userAlertsCache.ts (#5012): the CompanyAlert
// CTA now also writes from the SSG employer pages, the expired view and the
// orphan view, which cannot reach a file-private cache — their follows used to
// leave it stale for the rest of the session. Same semantics, one module up.

const shownAlertCtaSurfaces = new Set<string>();

function trackJobAlertCtaShownOnce(surface: 'job_match_pill' | 'job_board_filters', keyword: string): void {
  if (shownAlertCtaSurfaces.has(surface)) return;
  shownAlertCtaSurfaces.add(surface);
  Analytics.trackJobAlertCtaShown(surface, keyword);
}

// Non-target Swiss cities — jobs in these locations are kept but sorted AFTER target cantons.
const NON_TARGET_SWISS_CITY_KEYWORDS = [
 'zurich', 'zürich', 'geneva', 'genève', 'geneve', 'bern', 'berne',
 'basel', 'lausanne', 'winterthur', 'luzern', 'lucerne', 'st. gallen',
 'schaffhausen', 'solothurn', 'aarau', 'cheseaux',
];
const isNonTargetSwissCity = (locality: string) => {
 const lower = locality.toLowerCase();
 return NON_TARGET_SWISS_CITY_KEYWORDS.some(kw => lower.includes(kw));
};

// Combined check for sorting: non-target = foreign OR non-target Swiss
const isNonTargetCity = (locality: string) =>
 isForeignLocation(locality) || isNonTargetSwissCity(locality);

const CANTON_DISPLAY: Record<string, string> = {
 'TI': 'Ticino', 'GR': 'Graubünden', 'ZH': 'Zürich', 'BE': 'Bern',
 'LU': 'Luzern', 'BS': 'Basel', 'GE': 'Genève', 'VD': 'Vaud',
 'AG': 'Aargau', 'SG': 'St. Gallen', 'VS': 'Valais', 'FR': 'Fribourg',
 'NE': 'Neuchâtel', 'ZG': 'Zug', 'SH': 'Schaffhausen', 'SO': 'Solothurn',
 'BL': 'Basel-Landschaft', 'TG': 'Thurgau', 'SZ': 'Schwyz', 'GL': 'Glarus',
 'JU': 'Jura', 'NW': 'Nidwalden', 'OW': 'Obwalden', 'AR': 'Appenzell AR',
 'AI': 'Appenzell AI', 'UR': 'Uri',
};

type ContractType = 'full-time' | 'part-time' | 'temporary' | 'internship' | 'contract';
type JobCategory = 'tech' | 'finance' | 'health' | 'engineering' | 'admin' | 'hospitality' | 'sales' | 'other';
type DateRange = 'all' | '24h' | '3d' | '7d' | '30d' | '90d';

export interface JobListing {
 id: string;
 /** Source identity confidence persisted in the slim index across JSON reloads. */
 listingIdentityReliable?: boolean;
 slug?: string;
 slugByLocale?: Partial<Record<Locale, string>>;
 company: string;
 companyKey?: string;
 externalId?: string;
 officialApplicationEvidenceId?: string;
 companyLogoKey?: string | null;
 title: string;
 titleByLocale?: Partial<Record<Locale, string>>;
 location: string;
 canton: string;
 category: JobCategory;
 contract: ContractType;
 /**
  * Contract values exactly as the source record carries them. `contract`
  * above is the filter bucket of normalizeJobContract(), which defaults to
  * 'full-time' when nothing matches; the JobPosting employmentType reads
  * these instead, so an unstated contract stays unstated in the markup.
  */
 sourceContract?: string;
 employmentType?: string;
 contractType?: string;
 /** Canonical employer slug carried by the job-detail payload. */
 companySlug?: JobInput['companySlug'];
 /** Source deadline hint; the canonical builder supplies a fallback when absent. */
 validThrough?: string;
 deadline?: string;
 /** Provenance of the source or derived deadline; never emitted in JSON-LD. */
 validThroughSource?: JobInput['validThroughSource'];
 salaryMin?: number;
 salaryMax?: number;
 /** Provenance of the salary band — 'estimated' bands get an «(stima)»-style
  * suffix (see `SALARY_ESTIMATE_SUFFIX` in `build-plugins/shared/jobCardHtml.ts`,
  * the same convention used by the SSG job cards). */
 salarySource?: 'reported' | 'existing' | 'estimated';
 baseSalary?: {
 value?: {
 minValue?: number;
 maxValue?: number;
 currency?: string;
 };
 currency?: string;
 };
 currency: 'CHF' | 'EUR';
 description: string;
 descriptionPreview?: string;
 /** Stands for the preview in the compact catalogue (services/jobListGrouping.ts). */
 descriptionGroup?: number;
 /** A compact-catalogue row: `url` and `applyUrl` come with job-detail. */
 addressInDetail?: boolean;
 descriptionByLocale?: Partial<Record<Locale, string>>;
 requirements: string[];
 requirementsByLocale?: Partial<Record<Locale, string[]>>;
 streetAddress?: string;
 /** Internal provenance for the retained street value; never emitted in JSON-LD. */
 streetAddressSource?: JobInput['streetAddressSource'];
 companyRegisteredAddress?: JobInput['companyRegisteredAddress'];
 companyKnownAddress?: JobInput['companyKnownAddress'];
 postalCode?: string;
 addressLocality?: string;
 addressCountry?: string;
 featured: boolean;
 postingDateSource?: string;
 /** Resolved date for presentation only; source aliases stay upstream-owned. */
 displayPostingDate: string;
 datePosted?: string;
 postedDate: string;
 crawledAt?: string;
 firstSeenAt?: string;
 lastSeenAt?: JobInput['lastSeenAt'];
 lastObservedAt?: JobInput['lastObservedAt'];
 scrapedAt?: JobInput['scrapedAt'];
 updatedAt?: JobInput['updatedAt'];
 url?: string;
 applyUrl?: string;
 officialNoticeApplicationDelivery?: string;
 /** Public first-step fields observed on the employer's ATS page. */
 atsApplicationForm?: ATSApplicationFormSnapshot;
 source?: string;
 companyDomain?: string;
 /** Publisher-provided logo URL (https-only, projected from the publish form). */
 companyLogo?: string | null;
 qualityScore?: number;
 /** Markdown description (sponsored publisher ads only). */
 descriptionMd?: string | null;
 sector?: string;
 previousSlugs?: string[];
 previousSlugsByLocale?: Partial<Record<string, string[]>>;
 canonicalContent?: {
 version?: number;
 generatedAt?: string;
 byLocale?: Partial<Record<Locale, {
 summary?: string[];
 sections?: Array<{
 id?: string;
 heading?: string;
 paragraphs?: string[];
 bullets?: string[];
 }>;
 responsibilities?: string[];
 requirements?: string[];
 benefits?: string[];
 process?: string[];
 highlights?: string[];
 keywords?: string[];
 readingMinutes?: number;
 }>>;
 };
}

const JOB_EMAIL_ACCESS_KEY = 'frontaliere_job_email_access';

// Delay before the saved-jobs alert nudge toast slides in (#4467) — long
// enough to not collide with the save interaction that triggered it.
const SAVED_NUDGE_SHOW_DELAY_MS = 1200;
const JOB_AUTH_REDIRECT_SLUG_KEY = 'frontaliere_job_auth_redirect_slug';

// An ad's own page needs the detail runtime as soon as the board: ask for both together.
if (typeof window !== 'undefined' && (window as unknown as Record<string, unknown>).__JOB_SEED__) {
 void loadJobDetailRuntime().catch(() => {});
}

/** Module-level cache for per-job detail data (fetched on-demand when detail view opens). */
const jobDetailCache = new Map<string, Promise<Partial<JobListing>>>();

/** Resolved (settled) detail payloads, keyed by job id. Lets a later full-index
 * load re-apply enrichment it would otherwise clobber when it replaces `jobs`
 * (e.g. after a seeded first paint — see readSeededJob / finalize). */
const resolvedJobDetail = new Map<string, Partial<JobListing>>();

/**
 * Cap for the per-job detail caches. A long browsing session (many distinct
 * detail views, cross-canton jumps) otherwise grows `jobDetailCache` and
 * `resolvedJobDetail` without bound (#1516 item3). LRU-on-write: re-inserting a
 * key moves it to newest, so the active/most-recent job is never evicted (it is
 * read at the enrichment-loading check + the finalize re-enrich). Generous cap
 * covers heavy sessions while bounding heap to ~50 small detail payloads.
 */
const DETAIL_CACHE_MAX = 50;

function rememberInDetailCache<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key); // re-insert below → moves to newest (LRU on write)
  } else if (map.size >= DETAIL_CACHE_MAX) {
    const oldest = map.keys().next().value; // Map preserves insertion order
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Fetch a single job's detail data (~15KB) instead of the full locale file (~11MB).
 * Per-job detail files are generated at build time by localeJobsSplitPlugin. (FRO-detail-split)
 */
function fetchJobDetail(jobId: string): Promise<Partial<JobListing>> {
 if (!jobDetailCache.has(jobId)) {
 const promise = fetchJobDetailData(jobId)
 .then((data: unknown) => {
 const found = (data && typeof data === 'object' ? data : {}) as Partial<JobListing>;
 if (Object.keys(found).length === 0) return found;
 const detail: Partial<JobListing> = { ...found, addressInDetail: false };
 rememberInDetailCache(resolvedJobDetail, jobId, detail);
 return detail;
 })
 .catch(() => {
 if (jobDetailCache.get(jobId) === promise) jobDetailCache.delete(jobId);
 return {};
 });
 rememberInDetailCache(jobDetailCache, jobId, promise);
 }
 return jobDetailCache.get(jobId)!;
}

/**
 * Resilient variant of fetchJobDetail. window.__JOB_SEED__ bakes the job's
 * stable id at build time, but that id is a hash of a URL-derived fingerprint
 * (buildStableId) and is NOT carried forward when a crawled job's source URL
 * rotates (e.g. Coop's UUID-keyed posting URLs). The already-deployed static
 * page then carries an id that no longer exists in the regenerated dataset, so
 * /data/job-detail/<seed-id>.json 404s and the detail view shows the generic
 * "scovato nel monitoraggio" placeholder behind the unlock gate instead of the
 * real description.
 *
 * The slug, unlike the id, IS bridged (previousSlugs) and the live
 * jobs-slug-map.json maps it → the current id. So when the baked id misses,
 * resolve the current id from the slug map and retry once — mirroring the
 * slug→id bridge already used for cross-canton shard resolution.
 */
async function fetchJobDetailResilient(jobId: string, slug?: string | null): Promise<Partial<JobListing>> {
 const primary = await fetchJobDetail(jobId);
 if (Object.keys(primary).length > 0 || !slug) return primary;
 await ensureJobSlugEntriesLoaded([slug]);
 const liveId = getJobMetaForSlug(slug)?.id;
 if (!liveId || liveId === jobId) return primary;
 return fetchJobDetail(liveId);
}

const ARTICLE_STOP_WORDS = new Set(['del', 'dei', 'per', 'con', 'sul', 'fra', 'tra', 'una', 'non', 'che', 'come', 'cosa', 'dal', 'the', 'and', 'for', 'with', 'von', 'und', 'les', 'des', 'pour', 'dans']);
// A literal year (formerly '2025'/'2026'/'2027') would need rewriting every
// January (issue #5560); a four-digit-year test is a no-op for any year.
const YEAR_SLUG_TOKEN_RE = /^(19|20)\d{2}$/;

function slugTopicWordsJob(id: string): Set<string> {
 return new Set(id.split('-').filter(w => w.length > 2 && !ARTICLE_STOP_WORDS.has(w) && !YEAR_SLUG_TOKEN_RE.test(w)));
}

function saveJobAuthRedirectSlug(slug: string): void {
 try {
 sessionStorage.setItem(JOB_AUTH_REDIRECT_SLUG_KEY, slug);
 } catch {
 // Ignore storage failures (private mode / quota); auth can still complete.
 }
}

function readJobAuthRedirectSlug(): string | null {
 try {
 return sessionStorage.getItem(JOB_AUTH_REDIRECT_SLUG_KEY);
 } catch {
 return null;
 }
}

function clearJobAuthRedirectSlug(): void {
 try {
 sessionStorage.removeItem(JOB_AUTH_REDIRECT_SLUG_KEY);
 } catch {
 // Ignore storage failures.
 }
}

/** Find articles related to a job based on job-title/keyword ↔ article-slug overlap */
function getRelatedArticlesForJob(
 job: JobListing,
 articles: Article[],
 locale: Locale,
 t: (key: string) => string,
 count = 3,
): Article[] {
 const jobTitle = (job.titleByLocale?.[locale] ?? job.title).toLowerCase();
 const jobWords = new Set(jobTitle.split(/[\s\-/,()]+/).filter(w => w.length > 2 && !ARTICLE_STOP_WORDS.has(w)));
 const jobKeywords = (job.canonicalContent?.byLocale?.[locale]?.keywords ?? []).map(k => k.toLowerCase());

 const scoreArticle = (article: Article): number => {
 let score = 0;
 const articleWords = slugTopicWordsJob(article.id);

 for (const w of articleWords) {
 if (jobWords.has(w)) score += 4;
 if (jobKeywords.some(k => k.includes(w))) score += 2;
 }

 const articleTitle = t(`blog.article.${article.id}.title`).toLowerCase();
 if (!articleTitle.startsWith('blog.article.')) {
 const titleWords = articleTitle.split(/[\s\-/,()]+/).filter(w => w.length > 2 && !ARTICLE_STOP_WORDS.has(w));
 for (const w of titleWords) {
 if (jobWords.has(w)) score += 2;
 }
 }

 return score;
 };

 // Newest articles first — recency is preferred when scores tie or thresholds are met.
 const byDate = [...articles].sort((a, b) => b.date.localeCompare(a.date));

 // Stage 1: try the 5 most recent and return matches by score.
 const recentMatches = byDate.slice(0, 5)
 .map(article => ({ article, score: scoreArticle(article) }))
 .filter(x => x.score >= 4)
 .sort((a, b) => b.score - a.score)
 .slice(0, count)
 .map(x => x.article);
 if (recentMatches.length > 0) return recentMatches;

 // Stage 2: extend to the full archive in date order, take the first `count` that hit the threshold.
 const archiveMatches: Article[] = [];
 for (const article of byDate.slice(5)) {
 if (scoreArticle(article) >= 4) {
 archiveMatches.push(article);
 if (archiveMatches.length >= count) break;
 }
 }
 return archiveMatches;
}

/** Filter params that can be passed from SiteSearch to pre-apply filters on mount */
interface JobBoardFilterParams {
 location?: string;
 query?: string;
}

interface JobBoardProps {
 /** Notifies a host once the first authoritative view has committed. */
 onInitialContentReady?: () => void;
 /** The URL, or a list to put back, asks for what the static snapshot cannot show. */
 onBoardRequested?: () => void;
 /** The static snapshot of this page has given way to the board. */
 snapshotReleased?: boolean;
 /** The static snapshot holds the page: the board is mounted under it, unseen. */
 snapshotOwnsBody?: boolean;
 onPostJob?: () => void;
 initialJobSlug?: string;
 /** Query changes must also invalidate the memoized job-detail view. */
 locationSearch?: string;
 /** Pre-applied filters from SiteSearch navigation (location, search query) */
 initialFilterParams?: JobBoardFilterParams | null;
 /** Called after filter params have been consumed so they aren't re-applied */
 onFilterParamsConsumed?: () => void;
 onJobRouteChange?: (slug?: string, canton?: string) => void;
 isLoggedIn?: boolean;
 authUser?: any | null;
 authLoading?: boolean;
 onGoogleAuthRequired?: (attribution?: null, onError?: () => void) => Promise<any | null>;
 onFacebookAuthRequired?: () => Promise<any | null>;
 onRequireAuth?: () => void;
 /** Personalization feature flag (from Firebase Remote Config) */
 enablePersonalization?: boolean;
 /** Exact-job application-intent ranking flag (off by default). */
 enableApplicationIntentRanking?: boolean;
 /** Refresh local behavior after the account's private Firestore profile hydrates. */
 behaviorHydrationRevision?: number;
 /** User profile data for personalization scoring */
 userProfile?: import('@/components/pages/UserProfile').UserProfileData | null;
 /**
  * P7 — URL-driven canton pre-filter. When the user lands on
  * /cerca-lavoro-{canton}/, the router passes the 2-letter canton code
  * (e.g. 'TI', 'ZH', 'GE') here. JobBoard fetches that canton's shard
  * exclusively. Special value `'_AGGREGATE_'` (also exported as
  * AGGREGATE_CANTON_CODE) means "aggregator" — fetch top-N cantons
  * deduped. Undefined/null falls back to getDefaultCantonForVisit()
  * (referrer-aware default).
  */
 initialFilterCanton?: string | null;
}

/** Resolve the canton used when leaving any job-detail variant. */
export function resolveJobBoardReturnCanton(
 selectedJob: Pick<JobListing, 'canton' | 'location'> | null | undefined,
 initialJobSlug?: string,
 initialFilterCanton?: string | null,
): string | undefined {
 if (selectedJob) return resolveJobCanton(selectedJob);
 return (initialJobSlug ? getJobMetaForSlug(initialJobSlug)?.canton : undefined)
  || initialFilterCanton
  || undefined;
}

const CATEGORY_EMOJI: Record<JobCategory, string> = {
 tech: '💻',
 finance: '💰',
 health: '🏥',
 engineering: '⚙️',
 admin: '📋',
 hospitality: '🏨',
 sales: '🛒',
 other: '📌',
};

/** The same four sentences JobBridgeView, JobExpiredView and the static page carry. */
const COMPANY_MONITORING_COPY: Record<Locale, string> = {
 it: 'Frontaliere Ticino ha scovato questa opportunità nel monitoraggio aziende.',
 en: 'Frontaliere Ticino discovered this opportunity through company monitoring.',
 de: 'Frontaliere Ticino hat diese Möglichkeit im Unternehmensmonitoring entdeckt.',
 fr: 'Frontaliere Ticino a repéré cette opportunité dans le suivi des entreprises.',
};

const contractLabelKey: Record<DeclaredContractType, string> = {
 permanent: 'permanent',
 'fixed-term': 'fixedTerm',
 'full-time': 'fullTime',
 'part-time': 'partTime',
 temporary: 'temporary',
 contract: 'contract',
 internship: 'internship',
};

/**
 * Map a normalized contract type to the schema.org / publish-form
 * `employmentType` enum (FULL_TIME, PART_TIME, …). Shared by the JobPosting
 * structured data and the "Sei l'azienda?" claim pre-fill stash so a crawled
 * listing seeds the publisher form's employmentType instead of leaving it at
 * the default.
 */
const CONTRACT_TO_EMPLOYMENT_TYPE: Record<ContractType, string> = {
 'full-time': 'FULL_TIME',
 'part-time': 'PART_TIME',
 temporary: 'TEMPORARY',
 internship: 'INTERN',
 contract: 'CONTRACTOR',
};

/** Keep source-owned JobPosting values optional while normalizing API records;
 * the canonical builder supplies safe defaults at emission time. */
function normalizeOptionalSourceText(value: unknown): string | undefined {
 if (typeof value !== 'string') return undefined;
 const normalized = value.trim();
 return normalized || undefined;
}

/** Append UTM referral parameters to the effective application destination. */
function buildReferralUrl(job: JobListing): string {
 const raw = resolveJobApplicationUrl(job);
 try {
 const u = new URL(raw);
 u.searchParams.set('utm_source', 'frontaliereticino');
 u.searchParams.set('utm_medium', 'referral');
 u.searchParams.set('utm_campaign', 'job-board');
 u.searchParams.set('utm_content', job.slug || job.id);
 return u.toString();
 } catch {
 // Malformed URL — return as-is
 return raw;
 }
}

function companyLogoUrl(job: Pick<JobListing, 'company' | 'companyKey' | 'companyLogoKey' | 'companyDomain' | 'url' | 'companyLogo'>): string | null {
 const explicitLogo = resolveCompanyLogoUrl({
 company: job.company,
 companyKey: job.companyKey,
 companyLogoKey: job.companyLogoKey,
 companyDomain: job.companyDomain,
 url: job.url,
 companyLogo: job.companyLogo,
 });
 // cdnImageUrl rewrites a same-origin /images/{brands,…} logo path to the CDN
 // at runtime when offloaded (#1360); external favicon/clearbit URLs pass through
 // unchanged. CDN-down degrades via the <img onError> chain (handleCompanyLogoError).
 if (explicitLogo) return cdnImageUrl(explicitLogo);

 // No curated logo. We deliberately do NOT fall back to a Google favicon
 // (`s2/favicons`): it serves a generic grey-globe PNG for domains Google
 // can't resolve (e.g. crawled companies on ATS sub-domains) which browsers
 // render even on a 404, so onError never fires and the user sees the
 // broken-looking grey globe. Use the deterministic coloured-initials badge
 // instead — same data URI the static SEO renderer emits, so SPA and
 // pre-rendered HTML match.
 if (job.company && job.company.trim().length > 0) {
 return generateInitialsLogo(job.company);
 }
 return null;
}

/** Only persist fetchable HTTPS logos on an assisted order; initials data URIs stay client-side. */
function assistedApplicationCompanyLogo(job: JobListing): string | null {
 const logo = companyLogoUrl(job);
 if (!logo) return null;
 try {
  const parsed = new URL(logo, typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL);
  return parsed.protocol === 'https:' ? parsed.toString() : null;
 } catch {
  return null;
 }
}

export function normalizeIncomingJob(raw: any): JobListing {
 const title = String(raw?.title || '').trim();
 const description = String(raw?.description || '').trim();
 const company = String(raw?.company || '').trim() || 'Azienda';
 const companyKey = String(raw?.companyKey || '').trim() || undefined;
 const rawCompanyDomain = String(raw?.companyDomain || '').trim();
 const rawApplyUrl = String(raw?.applyUrl || '').trim();
 const displayPostingDate = resolveRolloutPostingDate(raw || {}, () => '') || '';

 const identity = normalizeListingIdentity(raw ?? {});
 const normalized: JobListing = {
 ...raw,
 ...identity,
 company,
 companyKey,
 title,
 location: String(raw?.location || '').trim() || DEFAULT_CANTON_DISPLAY,
 canton: String(raw?.canton || '').trim() || DEFAULT_CANTON,
 category: normalizeJobCategory(raw?.category, `${title} ${String(raw?.department || '')}`) as JobCategory,
 contract: normalizeJobContract(raw?.contract, title) as ContractType,
 sourceContract: String(raw?.contract || '').trim() || undefined,
 // These values are source-owned JobPosting fields. Keep them explicit in the
 // normalized listing so the selected-job SPA schema receives the same values
 // as the static builder, instead of relying on the raw object spread above.
 employmentType: normalizeOptionalSourceText(raw?.employmentType),
 contractType: normalizeOptionalSourceText(raw?.contractType),
 validThrough: normalizeOptionalSourceText(raw?.validThrough),
 deadline: normalizeOptionalSourceText(raw?.deadline),
 currency: String(raw?.currency || '').toUpperCase() === 'EUR' ? 'EUR' : 'CHF',
 description,
 requirements: Array.isArray(raw?.requirements)
 ? raw.requirements.map((item: unknown) => String(item || '').trim()).filter(Boolean)
 : [],
 featured: Boolean(raw?.featured),
 // Keep source publication aliases source-only. The firstSeenAt fallback lives
 // in displayPostingDate so a reported record with an invalid/missing source
 // date cannot be re-read as if its observation timestamp were reported.
 postingDateSource: raw?.postingDateSource,
 displayPostingDate,
 // Do not promote job.url (which may be an ATS host) into ownership proof.
 // Static SEO and runtime JSON-LD must both use the crawler's raw domain.
 companyDomain: rawCompanyDomain || undefined,
 applyUrl: rawApplyUrl || undefined,
  // The notice identity travels with its evidence ID: the destination resolver
  // accepts the reviewed evidence only when the two values are the same.
  externalId: String(raw?.externalId || '').trim() || undefined,
  officialApplicationEvidenceId: String(raw?.officialApplicationEvidenceId || '').trim() || undefined,
  officialNoticeApplicationDelivery: String(raw?.officialNoticeApplicationDelivery || '').trim() || undefined,
 sector: String(raw?.sector || '').trim() || undefined,
 };
 return copyListingIdentityProof(identity, normalized);
}

/** Yield large pool normalization so a search box remains responsive. */
function yieldToMainThread(): Promise<void> {
 return new Promise((resolve) => {
  if (typeof requestAnimationFrame === 'function') {
   requestAnimationFrame(() => resolve());
   return;
  }
  setTimeout(resolve, 0);
 });
}

/**
 * Keep background catalog work after a paint opportunity.
 *
 * The scheduler is intentionally independent from reader input: a first tap
 * must not be the event that starts the full-catalog fetch and its React
 * commit. The same boundary is also used for the static-snapshot handoff.
 */
function scheduleAfterPaintOpportunity(
 callback: () => void,
 idleTimeoutMs = 1000,
): () => void {
 if (typeof window === 'undefined') {
  callback();
  return () => {};
 }

 let cancelled = false;
 let idleHandle: number | null = null;
 let frameHandle: number | null = null;
 let timeoutHandle: number | null = null;
 const run = (): void => {
  if (!cancelled) callback();
 };
 const browserWindow = window as Window & {
  requestIdleCallback?: (idleCallback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
 };

 // Idle callbacks are scheduled outside the input event. The fallback adds a
 // frame plus a timer so browsers without requestIdleCallback get a paint
 // boundary before the catalog continuation starts. The timeout is caller-
 // controlled because the authoritative catalog must also stay outside the
 // initial LCP window.
 if (typeof browserWindow.requestIdleCallback === 'function') {
  idleHandle = browserWindow.requestIdleCallback(run, { timeout: idleTimeoutMs });
 } else {
  frameHandle = browserWindow.requestAnimationFrame(() => {
   timeoutHandle = browserWindow.setTimeout(run, idleTimeoutMs);
  });
 }

 return () => {
  cancelled = true;
  if (idleHandle !== null) browserWindow.cancelIdleCallback?.(idleHandle);
  if (frameHandle !== null) browserWindow.cancelAnimationFrame(frameHandle);
  if (timeoutHandle !== null) browserWindow.clearTimeout(timeoutHandle);
 };
}

async function normalizeJobPool(rawJobs: readonly unknown[]): Promise<JobListing[]> {
 const normalized: JobListing[] = [];
 const BATCH_SIZE = 512;
 for (let i = 0; i < rawJobs.length; i += 1) {
  if (isListingInventoryJob(rawJobs[i])) normalized.push(normalizeIncomingJob(rawJobs[i]));
  if ((i + 1) % BATCH_SIZE === 0 && i + 1 < rawJobs.length) {
   await yieldToMainThread();
  }
 }
 return dedupeJobsForListing(normalized);
}

/**
 * Build-seeded slim job record for the active job-detail page, injected by
 * jobsSeoPagesPlugin as `window.__JOB_SEED__`. Seeding `jobs` with this record
 * lets `selectedJob` resolve from the first paint — the detail view renders
 * immediately and fetches only /data/job-detail/<id>.json for the body, instead
 * of blocking on the ~1.2 MB (gzip) slim index. Returns null when absent (board
 * pages, SPA navigation) or malformed. (companion to the bridge/expired seeds)
 */
function readSeededJob(): JobListing | null {
 try {
 // Same document-scoping as the bridge global: __JOB_SEED__ is an inline
 // script belonging to ONE job-detail page and is never cleared by SPA
 // navigation, so without this the docstring's "returns null on SPA
 // navigation" was simply untrue. A stale seed did real damage: `finalize`
 // prepends it to the listing (a Ticino job at the top of the Zurich board
 // after /cerca-lavoro-ticino/<job>/ → /cerca-lavoro-zurigo/), and the
 // `if (seededJob)` branch of the load effect defers the index fetch to
 // requestIdleCallback — correct on a detail page where the index is
 // below-the-fold, wrong on a listing where the index IS the content.
 if (!onSeededDocument()) return null;
 const raw = (window as unknown as Record<string, unknown>).__JOB_SEED__;
 if (raw && typeof raw === 'object'
 && typeof (raw as { slug?: unknown }).slug === 'string'
 && (raw as { slug: string }).slug.trim()
 && typeof (raw as { id?: unknown }).id === 'string'
 && (raw as { id: string }).id.trim()) {
 return normalizeIncomingJob(raw);
 }
 } catch { /* SSR or missing */ }
 return null;
}

function readSeededEmployerHub(jobId: string | null): { slug: string; activeJobs: number } | undefined {
 if (!jobId || !onSeededDocument()) return undefined;
 const seed = (window as unknown as {
  __JOB_SEED__?: { id?: unknown; employerHub?: { slug?: unknown; activeJobs?: unknown } };
 }).__JOB_SEED__;
 const proof = seed?.employerHub;
 if (seed?.id !== jobId || typeof proof?.slug !== 'string' || typeof proof.activeJobs !== 'number'
   || !Number.isSafeInteger(proof.activeJobs)) return undefined;
 return { slug: proof.slug, activeJobs: proof.activeJobs };
}

export function formatSalary(
 job: Pick<JobListing, 'salaryMin' | 'salaryMax' | 'baseSalary' | 'currency' | 'salarySource'>,
 locale: Locale,
): string | null {
 const salaryMin = Number(job.salaryMin) || Number(job.baseSalary?.value?.minValue);
 if (!salaryMin || !Number.isFinite(salaryMin)) return null;
 const salaryMax = Number(job.salaryMax) || Number(job.baseSalary?.value?.maxValue);
 const min = (salaryMin / 1000).toFixed(0);
 const max = (salaryMax && Number.isFinite(salaryMax)) ? (salaryMax / 1000).toFixed(0) : null;
 const range = max ? `${job.currency} ${min}k – ${max}k` : `${job.currency} ${min}k+`;
 // Estimated bands are declared as such, same convention as the SSG job
 // cards (`SALARY_ESTIMATE_SUFFIX` in build-plugins/shared/jobCardHtml.ts).
 const suffix = salaryProvenanceSuffix(job.salarySource, locale);
 return suffix ? `${range} ${suffix}` : range;
}

/** Null when the listing declares no contract: then nothing is shown. */
export function contractTranslationKey(job: Pick<JobListing, 'sourceContract' | 'title'>): string | null {
 const declared = declaredJobContract(job.sourceContract, job.title);
 return declared ? `jobBoard.contract.${contractLabelKey[declared]}` : null;
}

function categoryTranslationKey(job: Pick<JobListing, 'category' | 'title'>): string {
 const normalized = normalizeJobCategory(job.category, job.title) as JobCategory;
 return `jobBoard.filter.${normalized}`;
}

function normalizeParagraphs(text: string): string[] {
 const clean = String(text || '').replace(/\s+/g, ' ').trim();
 if (!clean) return [];

 const byNewline = clean.split(/\n+/).map((p) => p.trim()).filter(Boolean);
 if (byNewline.length > 1) return byNewline;

 // Chunk long single-paragraph content into readable blocks.
 // Lookbehind-free sentence split: Safari <16.4 / many in-app browsers throw
 // "Invalid regular expression: invalid group specifier name" on (?<=…) and the
 // whole lazy chunk fails to parse. Capture the punctuation, drop the trailing
 // whitespace, split on a NUL sentinel absent from job text — byte-identical output.
 const sentences = clean.replace(/([.!?])\s+/g, '$1\u0000').split('\u0000').filter(Boolean);
 const blocks: string[] = [];
 let buffer = '';
 for (const sentence of sentences) {
 const candidate = buffer ? `${buffer} ${sentence}` : sentence;
 if (candidate.length > 320 && buffer) {
 blocks.push(buffer);
 buffer = sentence;
 } else {
 buffer = candidate;
 }
 }
 if (buffer) blocks.push(buffer);
 return blocks.length > 0 ? blocks : [clean];
}

/**
 * Pre-process a description that may have no newlines: inject \n before
 * common markdown-like structures so the line-by-line parser can detect them.
 */
/** Common job-description section headings across IT/EN/DE/FR.
 * Used by normalizeDescriptionBreaks to re-inject structure into flat text.
 * Shared pattern — reusable across different crawlers and renderers. */
const JOB_SECTION_KEYWORDS = [
 // IT — tasks & responsibilities
 'Mansioni', 'Compiti', 'Responsabilità', 'Il tuo lavoro', 'Il tuo nuovo lavoro',
 'Le tue mansioni', 'Le tue attività', 'Cosa ti aspetta', 'Descrizione del ruolo',
 // IT — requirements
 'Requisiti', 'Profilo', 'Il tuo profilo', 'Cosa porti con te', 'Cosa ti chiediamo',
 'Formazione e competenze', 'Competenze richieste',
 // IT — benefits & offer
 'Cosa ti offriamo', 'I tuoi vantaggi', 'Offriamo', 'Vantaggi',
 'Agevolazioni', 'Perfezionamento', 'Comunicazione & Cultura',
 'Assicurazione', 'Vacanze', 'Salute',
 // IT — contact & other
 'Le tue persone di contatto', 'Contatti', 'Sede di lavoro', 'Informazioni aggiuntive',
 // EN
 'Your tasks', 'Your responsibilities', 'What you will do', 'Role description',
 'What we offer', 'What we expect', 'Your profile', 'Requirements', 'Benefits',
 'Your benefits', 'What you bring', 'About us', 'Contact',
 'Key Responsibilities', 'Role Focus', 'Experience & Skills Required',
 'What Success Looks Like', 'Our Commitment to Diversity and Inclusion',
 'Qualifications', 'Skills', 'Education', 'Responsibilities',
 'Job Description', 'Job Summary', 'Who We Are', 'Who You Are',
 'What You Bring', 'Nice to Have', 'Preferred Qualifications',
 // DE
 'Deine Aufgaben', 'Ihre Aufgaben', 'Aufgaben', 'Was wir bieten',
 'Was wir erwarten', 'Dein Profil', 'Ihr Profil', 'Anforderungen', 'Vorteile',
 'Deine Vorteile', 'Ihre Vorteile', 'Kontakt', 'Über uns',
 // FR
 'Vos missions', 'Vos tâches', 'Ce que nous offrons', 'Ce que nous attendons',
 'Votre profil', 'Exigences', 'Avantages', 'Vos avantages', 'Contact', 'À propos',
].join('|');

/**
 * Pre-process a description that may have no newlines: inject \n before
 * common markdown-like structures so the line-by-line parser can detect them.
 */
function normalizeDescriptionBreaks(raw: string): string {
 let s = raw;
 // 1. Insert \n before ## headings that appear inline.
 // Use [^#\n] to avoid splitting WITHIN ## markers (e.g. ## → #\n#)
 s = s.replace(/([^#\n])\s*(#{1,3}\s)/g, '$1\n$2');
 // 2. Insert \n before bullet items that appear inline (after sentence-ending punctuation)
 s = s.replace(/([.!?:])\s+(-\s)/g, '$1\n$2');
 // 3. Split on common section title patterns — match after punctuation or after word boundary
 // (many crawled descriptions don't have punctuation before section titles)
 // 3a. Handle section keyword at the very start of the string (no preceding whitespace)
 s = s.replace(new RegExp(`^(?=${JOB_SECTION_KEYWORDS})(?=[A-ZÀ-ÖÙ-Ü])`), '## ');
 // 3b. Handle section keywords mid-text (preceded by whitespace)
 const sectionRe = new RegExp(
 `(\\s)(?=${JOB_SECTION_KEYWORDS})(?=[A-ZÀ-ÖÙ-Ü])`,
 'g'
 );
 s = s.replace(sectionRe, '\n## ');
 // 4. Sub-section labels ending with" :" (e.g."Agevolazioni :","Vacanze :")
 // followed by comma-separated items → split into heading + bullet list
 s = s.replace(
 /## ((?:Agevolazioni|Perfezionamento|Comunicazione (?:& |e )Cultura|Assicurazione|Vacanze|Salute|[A-ZÀ-Ü][^\n:]{2,40}))\s*:\s*([^\n]+)/g,
 (_match, heading: string, body: string) => {
 const items = body.split(/,\s*/).map(i => i.trim()).filter(Boolean);
 if (items.length >= 2) {
 return `## ${heading}\n${items.map(i => `- ${i}`).join('\n')}`;
 }
 return `## ${heading}\n${body}`;
 }
 );
 // 5. Split flat section bodies into bullet points.
 // After section headings are injected, some sections have a single long paragraph
 // where individual tasks/requirements are concatenated without line breaks.
 // Detect sentence boundaries and convert to bullet points.
 s = splitSectionBodiesIntoBullets(s);
 return s;
}

/**
 * After section headings (## ...) are injected, detect flat paragraph blocks
 * within each section and split them into bullet points at sentence boundaries.
 *
 * Only applies when:
 * - The section body is a single long line (>120 chars)
 * - The body has no existing bullets or sub-headings
 *
 * Heuristic: split at sentence-end + capital-letter boundaries, while
 * avoiding false splits inside abbreviations ("ecc.","dott.","art.").
 */
function splitSectionBodiesIntoBullets(text: string): string {
 // Split into sections: everything between ## lines
 const sections = text.split(/(?=\n## )/);

 return sections.map(section => {
 // If this section has a heading, process its body
 const headingMatch = section.match(/^(\n## [^\n]+)\n([\s\S]*)$/);
 if (!headingMatch) return section; // No heading → leave as-is

 const heading = headingMatch[1];
 const body = headingMatch[2].trim();

 // Skip if body already has structure (bullets, headings, or multiple lines)
 if (!body || body.length < 120) return section;
 if (/^[-•*]\s/m.test(body)) return section; // already has bullets
 if (/^#{1,3}\s/m.test(body)) return section; // has sub-headings
 if ((body.match(/\n/g) || []).length >= 3) return section; // already split

 // Try ' - ' as list separator before sentence-boundary splitting
 // Handles Italian infinitive lists (organizzare, collaborare, etc.)
 const dashParts = body.split(/ - (?=[a-zA-ZÀ-ÖÙ-Üà-öù-ü])/);
 if (dashParts.length >= 3) {
 const cleanedDashParts = dashParts.map((s) => s.trim()).filter((s) => s.length > 8);
 if (cleanedDashParts.length >= 3) {
 return `${heading}\n${cleanedDashParts.map((item) => `- ${item}`).join('\n')}`;
 }
 }

 // Try to split body into bullet items at sentence boundaries
 const items = splitFlatTextIntoItems(body);
 if (items.length >= 2) {
 return `${heading}\n${items.map(item => `- ${item}`).join('\n')}`;
 }
 return section;
 }).join('');
}

/** Common abbreviations that end with a period but are NOT sentence boundaries. */
const ABBREVIATION_PATTERN = /(?:ecc|etc|dott|sig|ing|arch|prof|art|nr|tel|fax|p\.es|ca|vs|es|cfr|pag|par|cap|vol|sez|all|min|max|approx|incl)$/i;

/**
 * Split a flat paragraph of text into logical items (tasks, requirements, etc.)
 * by detecting sentence boundaries.
 *
 * Strategy:
 * - Primary: split after sentence-ending punctuation (. ! ? )) followed by a Capital letter
 * - Secondary: split at implicit boundaries where a lowercase word is followed
 * by a Capital-letter word that starts a new independent clause (no period)
 * - Guard: don't split after known abbreviations (ecc., dott., etc.)
 * - Guard: don't split if resulting items would be too short (<30 chars)
 */
function splitFlatTextIntoItems(text: string): string[] {
 const items: string[] = [];
 let current = '';

 // Tokenize by splitting on spaces while preserving the space.
 // Lookbehind-free (Safari <16.4 compat): insert a NUL sentinel after every
 // whitespace char, then split on it — keeps trailing whitespace attached to
 // each token exactly like the old /(?<=\s)/ split did.
 const words = text.replace(/(\s)/g, '$1\u0000').replace(/\u0000$/, '').split('\u0000');

 for (const word of words) {
 const trimmed = word.trimStart();
 const prevText = current.trimEnd();

 // Check if this word starts a new sentence/item
 if (prevText.length >= 30 && trimmed.length > 0) {
 const startsWithCapital = /^[A-ZÀ-ÖÙ-Ü]/.test(trimmed);

 if (startsWithCapital) {
 // Case A: previous text ends with sentence-ending punctuation
 const endsWithPunctuation = /[.!?)]$/.test(prevText);
 const isAbbreviation = ABBREVIATION_PATTERN.test(prevText.replace(/[.)]$/, ''));

 // Case B: previous text does NOT end with punctuation, but this looks
 // like a new independent clause (capital letter, not a common word
 // that follows naturally like"Il","La","Un","Per", etc. which
 // might be mid-sentence continuations)
 const looksLikeNewClause = !endsWithPunctuation &&
 /[a-zà-öù-ü)]$/.test(prevText) &&
 /^[A-ZÀ-ÖÙ-Ü][a-zà-öù-ü]/.test(trimmed) &&
 // Only split at implicit boundaries if the preceding word is short
 // (end of a task phrase) — avoid splitting mid-sentence continuations
 prevText.length >= 50;

 if ((endsWithPunctuation && !isAbbreviation) || looksLikeNewClause) {
 items.push(current.trim());
 current = '';
 }
 }
 }

 current += word;
 }

 if (current.trim()) {
 items.push(current.trim());
 }

 // Validate: all items should be reasonable length
 // If any item is too short (<25 chars), merge it with the previous one
 const merged: string[] = [];
 for (const item of items) {
 if (merged.length > 0 && item.length < 25) {
 merged[merged.length - 1] += ' ' + item;
 } else {
 merged.push(item);
 }
 }

 // Only return split result if we got at least 2 meaningful items
 return merged.length >= 2 ? merged : [text];
}

/** Render an Inline[] from the shared parser AST into React text/strong/em. */
function renderInlines(inlines: JobDescInline[]): React.ReactNode {
 return inlines.map((tok, i) => {
 if (tok.kind === 'strong') return <strong key={i}>{tok.value}</strong>;
 if (tok.kind === 'em') return <em key={i}>{tok.value}</em>;
 return <React.Fragment key={i}>{tok.value}</React.Fragment>;
 });
}

/** Render a Block[] from the shared parser AST as JSX. */
function renderJobDescBlocks(blocks: JobDescBlock[]): React.ReactNode[] {
 return blocks.map((block, i) => {
 if (block.kind === 'heading') {
 // S5: real H2 for sections, H3 for sub-sections. S3: no border-l stripe,
 // hierarchy via type weight + spacing only.
 if (block.level === 2) {
 return (
 <h2
 key={`h2-${i}`}
 className="text-base font-semibold font-display text-heading mt-6 mb-2 first:mt-0"
 >
 {renderInlines(block.children)}
 </h2>
 );
 }
 return (
 <h3
 key={`h3-${i}`}
 className="text-sm font-semibold text-heading mt-4 mb-1 first:mt-0"
 >
 {renderInlines(block.children)}
 </h3>
 );
 }
 if (block.kind === 'paragraph') {
 return (
 <p key={`p-${i}`} className="text-sm leading-relaxed text-body">
 {renderInlines(block.children)}
 </p>
 );
 }
 const ListTag = block.ordered ? 'ol' : 'ul';
 const listClass = block.ordered
 ? 'space-y-1.5 pl-5 list-decimal marker:text-accent'
 : 'space-y-1.5 pl-4 list-disc marker:text-accent';
 return (
 <ListTag key={`list-${i}`} className={listClass}>
 {block.items.map((item, j) => (
 <li key={j} className="text-sm leading-relaxed text-body">
 {renderInlines(item)}
 </li>
 ))}
 </ListTag>
 );
 });
}

/** Parse crawled markdown-like job description into structured JSX blocks
 * via the shared parser (`@/build-plugins/shared/jobDescription/parser`).
 * The shared parser fixes S1 (literal `**`), S2 (mis-promotion of prose to
 * heading), S4 (dedup), S8 (separator stripping). The render layer enforces
 * S3 (no border-l stripe) and S5 (real H2 hierarchy). */
export function renderFormattedDescription(raw: string): React.ReactNode {
 const text = String(raw || '').trim();
 if (!text) return null;
 const blocks = parseJobDescription(text);
 if (blocks.length === 0) {
 return normalizeParagraphs(text).map((p, i) => (
 <p key={i} className="text-sm leading-relaxed text-body">{p}</p>
 ));
 }
 return renderJobDescBlocks(blocks);
}

const NOISY_REQUIREMENT_PATTERNS = [
 /^how you will make a difference/i,
 /^skills that will make you succeed/i,
 /^streamlined recruitment process/i,
 /^eligibility requirements/i,
 /^job description/i,
 /^stellenbeschreibung/i,
 /^beschreibung/i,
 /^profil$/i,
 /^requirements?$/i,
 /^requisiti$/i,
 /^competenze richieste$/i,
 /hiring manager/i,
 /recruiter/i,
 /potential business case/i,
 /streamlined recruitment/i,
 /eligibility requirements/i,
];

function sanitizeRequirementTokens(items: string[]): string[] {
 const out: string[] = [];
 const seen = new Set<string>();
 for (const raw of items) {
 const chunks = String(raw || '')
 .split(/(?:\n|;|•|·|▪|◦|\u2022|\u25AA)/g)
 .map((s) => s.replace(/\s+/g, ' ').replace(/^[\s\-–—•·▪◦,:;()]+|[\s\-–—•·▪◦,:;()]+$/g, '').trim())
 .filter(Boolean);
 for (const chunk of chunks) {
 if (chunk.length < 8 || chunk.length > 120) continue;
 if (/[<>]/.test(chunk)) continue;
 if (NOISY_REQUIREMENT_PATTERNS.some((rx) => rx.test(chunk))) continue;
 const key = chunk.toLowerCase();
 if (seen.has(key)) continue;
 seen.add(key);
 out.push(chunk);
 if (out.length >= 10) return out;
 }
 }
 return out;
}

// `CanonicalLocaleContent` is now defined in
// `@/services/jobs/canonicalFallback` (imported at the top of this file).

const CANONICAL_COPY_BY_LOCALE: Record<'it' | 'en' | 'de' | 'fr', {
 summary: string;
 highlights: string;
 responsibilities: string;
 requirements: string;
 benefits: string;
 process: string;
 keywords: string;
 details: string;
 reading: string;
}> = {
 it: {
 summary: 'Panoramica',
 highlights: 'Punti chiave',
 responsibilities: 'Mansioni principali',
 requirements: 'Competenze richieste',
 benefits: 'Cosa offre l’azienda',
 process: 'Come candidarsi',
 keywords: 'Ricerche correlate',
 details: 'Dettagli del ruolo',
 reading: 'Tempo di lettura',
 },
 en: {
 summary: 'Role overview',
 highlights: 'Key points',
 responsibilities: 'Main responsibilities',
 requirements: 'Required skills',
 benefits: 'What the company offers',
 process: 'Application process',
 keywords: 'Related searches',
 details: 'Role details',
 reading: 'Reading time',
 },
 de: {
 summary: 'Rollenüberblick',
 highlights: 'Kernpunkte',
 responsibilities: 'Hauptaufgaben',
 requirements: 'Geforderte Kompetenzen',
 benefits: 'Was das Unternehmen bietet',
 process: 'Bewerbungsprozess',
 keywords: 'Verwandte Suchen',
 details: 'Stellendetails',
 reading: 'Lesezeit',
 },
 fr: {
 summary: 'Vue d’ensemble du poste',
 highlights: 'Points clés',
 responsibilities: 'Responsabilités principales',
 requirements: 'Compétences requises',
 benefits: 'Ce que l’entreprise offre',
 process: 'Processus de candidature',
 keywords: 'Recherches associées',
 details: 'Détails du poste',
 reading: 'Temps de lecture',
 },
};

function getCanonicalCopy(locale: Locale) {
 return CANONICAL_COPY_BY_LOCALE[(locale in CANONICAL_COPY_BY_LOCALE ? locale : 'it') as 'it' | 'en' | 'de' | 'fr'];
}

const CONTACT_EMAIL_REGEX = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const CONTACT_TOKEN_REGEX = /([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:(?:\+|00)\d[\d\s()./-]{5,}\d|\b\d[\d\s()./-]{6,}\d\b))/gi;
const ISO_DATE_CONTACT_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_RANGE_CONTACT_REGEX = /\b\d{4}\s*\/\s*\d{4}\b/;
const PUBLIC_SITE_URL = 'https://frontaliereticino.ch';

// BLOCK-B: Regionalize for national expansion — currently hardcodes Ticino/Tessin text
const MAILTO_COPY_BY_LOCALE: Record<'it' | 'en' | 'de' | 'fr', {
 subject: (jobTitle: string, company: string) => string;
 intro: (jobTitle: string, company: string) => string;
 placeholder: string;
 footerLead: string;
 footerCta: string;
}> = {
 it: {
 subject: (jobTitle, company) => `Candidatura per ${jobTitle} - ${company}`,
 intro: (jobTitle, company) => `Buongiorno,\n\nvi contatto in merito alla posizione"${jobTitle}" presso ${company}.`,
 placeholder: '[Scrivi qui il tuo messaggio]',
 footerLead: 'Offerta trovata su Frontaliere Ticino.',
 footerCta: 'Torna su frontaliereticino.ch per altre offerte, stipendi netti e dritte utili per frontalieri.',
 },
 en: {
 subject: (jobTitle, company) => `Application for ${jobTitle} - ${company}`,
 intro: (jobTitle, company) => `Hello,\n\nI am reaching out regarding the"${jobTitle}" position at ${company}.`,
 placeholder: '[Write your message here]',
 footerLead: 'Job found on Frontaliere Ticino.',
 footerCta: 'Come back to frontaliereticino.ch for more jobs, net salary tools and cross-border work tips.',
 },
 de: {
 subject: (jobTitle, company) => `Bewerbung für ${jobTitle} - ${company}`,
 intro: (jobTitle, company) => `Guten Tag,\n\nich kontaktiere Sie wegen der Position"${jobTitle}" bei ${company}.`,
 placeholder: '[Schreiben Sie hier Ihre Nachricht]',
 footerLead: 'Stellenangebot gefunden auf Frontaliere Ticino.',
 footerCta: 'Kommen Sie auf frontaliereticino.ch zurück für weitere Jobs, Nettolohn-Tools und Tipps für Grenzgänger.',
 },
 fr: {
 subject: (jobTitle, company) => `Candidature pour ${jobTitle} - ${company}`,
 intro: (jobTitle, company) => `Bonjour,\n\nje vous contacte au sujet du poste"${jobTitle}" chez ${company}.`,
 placeholder: '[Ecrivez votre message ici]',
 footerLead: 'Offre trouvee sur Frontaliere Ticino.',
 footerCta: 'Revenez sur frontaliereticino.ch pour d autres offres, des outils salaire net et des conseils frontaliers.',
 },
};

function getMailtoCopy(locale: Locale) {
 return MAILTO_COPY_BY_LOCALE[(locale in MAILTO_COPY_BY_LOCALE ? locale : 'it') as 'it' | 'en' | 'de' | 'fr'];
}

function normalizeContactPhone(phone: string): string {
 const trimmed = String(phone || '').trim();
 const withIntlPrefix = trimmed.replace(/^00/, '+');
 const cleaned = withIntlPrefix.replace(/[^\d+]/g, '');
 return cleaned.startsWith('+') ? `+${cleaned.slice(1).replace(/\+/g, '')}` : cleaned.replace(/\+/g, '');
}

export function isLikelyPhone(value: string): boolean {
 const normalized = String(value || '').trim();
 if (ISO_DATE_CONTACT_REGEX.test(normalized)) return false;
 if (YEAR_RANGE_CONTACT_REGEX.test(normalized)) return false;
 const digits = normalized.replace(/\D/g, '');
 return digits.length >= 7;
}

function buildContactMailto(email: string, job: JobListing, locale: Locale, jobUrl: string): string {
 const copy = getMailtoCopy(locale);
 const jobTitle = sanitizeJobTitle(jobDisplayTitle(job));
 const subject = copy.subject(jobTitle, job.company);
 const body = [
 copy.intro(jobTitle, job.company),
 '',
 copy.placeholder,
 '',
 '---',
 copy.footerLead,
 jobUrl,
 copy.footerCta,
 PUBLIC_SITE_URL,
 ].join('\n');

 return `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function renderContactRichText(
 text: string,
 job: JobListing,
 locale: Locale,
 jobUrl: string,
): React.ReactNode[] {
 const normalized = String(text || '').trim();
 if (!normalized) return [];

 const nodes: React.ReactNode[] = [];
 let lastIndex = 0;
 let match: RegExpExecArray | null;

 CONTACT_TOKEN_REGEX.lastIndex = 0;
 while ((match = CONTACT_TOKEN_REGEX.exec(normalized)) !== null) {
 const [raw] = match;
 const start = match.index;
 const end = start + raw.length;

 if (start > lastIndex) nodes.push(normalized.slice(lastIndex, start));

 if (raw.includes('@')) {
 const email = raw.match(CONTACT_EMAIL_REGEX)?.[0] || raw;
 nodes.push(
 <a
 key={`email-${start}-${email}`}
 href={buildContactMailto(email, job, locale, jobUrl)}
 className="font-semibold text-accent underline decoration-accent-border underline-offset-2 hover:text-accent "
 >
 {email}
 </a>
 );
 } else if (isLikelyPhone(raw)) {
 nodes.push(
 <a
 key={`phone-${start}-${raw}`}
 href={`tel:${normalizeContactPhone(raw)}`}
 className="font-semibold text-success underline decoration-success-border underline-offset-2 hover:text-success "
 >
 {raw}
 </a>
 );
 } else {
 nodes.push(raw);
 }

 lastIndex = end;
 }

 if (lastIndex < normalized.length) nodes.push(normalized.slice(lastIndex));
 return nodes.length > 0 ? nodes : [normalized];
}

function cleanHighlightChips(value: unknown, max = 6): string[] {
 if (!Array.isArray(value)) return [];
 const seen = new Set<string>();
 const out: string[] = [];
 for (const item of value) {
 const clean = stripCanonicalLeadLabel(String(item || '').replace(/\s+/g, ' ').trim());
 if (!clean) continue;
 if (clean.length < 4 || clean.length > 90) continue;
 const words = clean.split(/\s+/).filter(Boolean);
 if (words.length < 2 || words.length > 12) continue;
 if (/[:;|]/.test(clean) && words.length > 8) continue;
 if (/[.!?]\s/.test(clean) && words.length > 8) continue;
 if (/^(requisiti|competenze|mansioni|dettagli|cosa offriamo|profilo|contatti)$/i.test(clean)) continue;
 // Filter section-header fragments that contain ' - ' separator
 if (/ - /.test(clean) && words.length > 3) continue;
 const key = canonicalItemKey(clean);
 if (!key || seen.has(key)) continue;
 seen.add(key);
 out.push(clean);
 if (out.length >= max) break;
 }
 return out;
}

function stripCanonicalLeadLabel(value: string): string {
 return String(value || '')
 .replace(/\s+/g, ' ')
 .replace(
 /^(?:mansioni principali|mansioni|compiti|responsabilita principali|responsabilita|requisiti necessari|requisiti auspicati|requisiti|competenze richieste|profilo richiesto|profilo|osservazioni|benefit|cosa offre l'azienda|cosa offre l’azienda|cosa ti offriamo|come candidarsi|contatti|dettagli(?: del ruolo| ulteriori)?|note|main responsibilities|required skills|requirements|benefits|application process|contacts?|role details|stellendetails|détails du poste)\s*[:\-–—]?\s*/i,
 ''
 )
 .trim();
}

function canonicalItemKey(value: string): string {
 return stripCanonicalLeadLabel(String(value || ''))
 .toLowerCase()
 .normalize('NFD')
 .replace(/[\u0300-\u036f]/g, '')
 .replace(/[^a-z0-9\s]/g, ' ')
 .replace(/\s+/g, ' ')
 .trim();
}

/**
 * Normalised key for deduping/matching city names across diacritic and
 * separator variants (Z\u00fcrich/Zurich, Gen\u00e8ve/Geneve, Davos-Platz/Davos Platz).
 * Used by BOTH the location-filter option list and the filter predicate so a
 * merged option still matches every spelling variant present in the data.
 */
function normalizeLocalityKey(value: string): string {
 return String(value || '')
 .toLowerCase()
 .normalize('NFD')
 .replace(/[\u0300-\u036f]/g, '')
 .replace(/[^a-z0-9]+/g, ' ')
 .trim();
}

function canonicalItemsEquivalent(a: string, b: string): boolean {
 const ka = canonicalItemKey(a);
 const kb = canonicalItemKey(b);
 if (!ka || !kb) return false;
 if (ka === kb) return true;

 const short = ka.length <= kb.length ? ka : kb;
 const long = ka.length > kb.length ? ka : kb;
 if (short.length >= 28 && long.includes(short)) return true;

 const tokensA = new Set(ka.split(' ').filter((t) => t.length >= 3));
 const tokensB = new Set(kb.split(' ').filter((t) => t.length >= 3));
 const minTokens = Math.min(tokensA.size, tokensB.size);
 if (minTokens < 5) return false;
 let overlap = 0;
 for (const token of tokensA) {
 if (tokensB.has(token)) overlap += 1;
 }
 return overlap / minTokens >= 0.85;
}

function isResidualNoteMeaningful(value: string): boolean {
 const clean = stripCanonicalLeadLabel(String(value || '').replace(/\s+/g, ' ').trim());
 if (!clean) return false;
 if (clean.length < 20) return false;
 if (/^(?:osservazioni|requisiti|mansioni|compiti|dettagli|note|contatti|chiave|\?)$/i.test(clean)) return false;
 if (!/[a-zA-ZÀ-ÖØ-öø-ÿ0-9]/.test(clean)) return false;
 return true;
}

function isDetailLikeSection(section: { id: string; heading: string }): boolean {
 const scope = `${String(section.id || '')} ${String(section.heading || '')}`.toLowerCase();
 return /(detail|dettagl|note|append|extra|altro|misc|ulterior)/.test(scope);
}

function dedupeSectionItems(items: string[], baseline: string[], max: number, requireResidualMeaning: boolean): string[] {
 const out: string[] = [];
 for (const raw of items) {
 const clean = String(raw || '').replace(/\s+/g, ' ').trim();
 if (!clean || clean.length < 3) continue;
 const normalized = stripCanonicalLeadLabel(clean) || clean;
 if (requireResidualMeaning && !isResidualNoteMeaningful(normalized)) continue;
 if (baseline.some((existing) => canonicalItemsEquivalent(normalized, existing))) continue;
 if (out.some((existing) => canonicalItemsEquivalent(normalized, existing))) continue;
 out.push(normalized);
 if (out.length >= max) break;
 }
 return out;
}

function normalizeCanonicalSections(value: unknown): CanonicalLocaleContent['sections'] {
 if (!Array.isArray(value)) return [];
 const out: CanonicalLocaleContent['sections'] = [];
 for (const raw of value) {
 const section = raw as {
 id?: unknown;
 heading?: unknown;
 paragraphs?: unknown;
 bullets?: unknown;
 };
 const heading = String(section?.heading || '').replace(/\s+/g, ' ').trim();
 const paragraphs = cleanCanonicalItems(section?.paragraphs, 8);
 const bullets = cleanCanonicalItems(section?.bullets, 10);
 if (!heading && paragraphs.length === 0 && bullets.length === 0) continue;
 out.push({
 id: String(section?.id || 'details').trim() || 'details',
 heading: heading || 'Details',
 paragraphs,
 bullets,
 });
 if (out.length >= 8) break;
 }
 return out;
}

// Fallback canonical-content splitter is now defined in
// `@/services/jobs/canonicalFallback` (imported at the top of this file).
// The shared module is consumed by both this SPA component and
// `build-plugins/jobsSeoPagesPlugin.ts` so the hydrated DOM and the static
// HTML emitted to dist/ render the same sectioned job-detail timeline.

function isSparseCanonicalContent(content: CanonicalLocaleContent | undefined | null): boolean {
 if (!content) return true;
 const summary = cleanCanonicalItems(content.summary, 3);
 const responsibilities = cleanCanonicalItems(content.responsibilities, 12);
 const requirements = cleanCanonicalItems(content.requirements, 12);
 const benefits = cleanCanonicalItems(content.benefits, 10);
 const process = cleanCanonicalItems(content.process, 8);
 const sections = normalizeCanonicalSections(content.sections);
 const sectionItems = sections.reduce((total, section) => (
 total + cleanCanonicalItems(section.paragraphs, 8).length + cleanCanonicalItems(section.bullets, 10).length
 ), 0);

 return summary.length === 0 || (responsibilities.length + requirements.length + benefits.length + process.length + sectionItems) < 3;
}

function canonicalContentRichnessScore(content: CanonicalLocaleContent | undefined | null): number {
 if (!content) return 0;
 const summary = cleanCanonicalItems(content.summary, 3);
 const responsibilities = cleanCanonicalItems(content.responsibilities, 12);
 const requirements = cleanCanonicalItems(content.requirements, 12);
 const benefits = cleanCanonicalItems(content.benefits, 10);
 const process = cleanCanonicalItems(content.process, 8);
 const sections = normalizeCanonicalSections(content.sections);
 const sectionItems = sections.reduce((total, section) => (
 total + cleanCanonicalItems(section.paragraphs, 8).length + cleanCanonicalItems(section.bullets, 10).length
 ), 0);

 return (
 summary.length * 2 +
 responsibilities.length * 3 +
 requirements.length * 3 +
 benefits.length * 2 +
 process.length * 2 +
 sectionItems
 );
}

function readCanonicalLocaleContent(job: JobListing, locale: Locale, description: string, requirements: string[]): CanonicalLocaleContent {
 const byLocale = job.canonicalContent?.byLocale;
 // Cast: byLocale entries use all-optional fields but functions expect the full type
 const selected = byLocale?.[locale] as unknown as CanonicalLocaleContent | undefined;
 const fallbackCanonical = buildFallbackCanonicalContent(description, requirements, locale);
 if (!selected || isSparseCanonicalContent(selected)) return fallbackCanonical;
 if (canonicalContentRichnessScore(selected) + 6 < canonicalContentRichnessScore(fallbackCanonical)) {
 return fallbackCanonical;
 }

 const summary = cleanCanonicalItems(selected.summary, 3);
 const rawSections = normalizeCanonicalSections(selected.sections);
 const structuredRequirements = cleanCanonicalItems(selected.requirements, 12);
 const reading = Number(selected.readingMinutes);
 const responsibilities = cleanCanonicalItems(selected.responsibilities, 12);
 const mergedRequirements = structuredRequirements.length > 0
 ? structuredRequirements
 : cleanCanonicalItems(requirements, 12);
 const benefits = cleanCanonicalItems(selected.benefits, 10);
 const process = cleanCanonicalItems(selected.process, 8);
 const highlights = cleanCanonicalItems(selected.highlights, 8);
 const keywords = cleanCanonicalItems(selected.keywords, 8);
 const effectiveSummary = summary.length > 0 ? summary : fallbackCanonical.summary;

 // Global baseline used for semantic dedup:
 // details/notes must contain only residual, meaningful content not already used elsewhere.
 const baseline: string[] = [
 ...effectiveSummary,
 ...responsibilities,
 ...mergedRequirements,
 ...benefits,
 ...process,
 ...highlights,
 ...keywords,
 ];

 const sections: CanonicalLocaleContent['sections'] = [];
 for (const section of rawSections) {
 const detailLike = isDetailLikeSection(section);
 const cleanedParagraphs = dedupeSectionItems(section.paragraphs, baseline, 8, detailLike);
 const cleanedBullets = dedupeSectionItems(section.bullets, [...baseline, ...cleanedParagraphs], 10, detailLike);
 if (cleanedParagraphs.length === 0 && cleanedBullets.length === 0) continue;
 const cleanedSection = {
 ...section,
 paragraphs: cleanedParagraphs,
 bullets: cleanedBullets,
 };
 sections.push(cleanedSection);
 baseline.push(...cleanedParagraphs, ...cleanedBullets);
 }

 return {
 summary: effectiveSummary,
 sections,
 responsibilities,
 requirements: mergedRequirements,
 benefits,
 process,
 highlights,
 keywords,
 readingMinutes: Number.isFinite(reading) && reading > 0
 ? Math.round(reading)
 : Math.max(1, Math.round(String(description || '').replace(/\s+/g, ' ').trim().split(/\s+/).length / 180)),
 };
}

// Both were hand-written copies of the shared normalisation (#5012 review): the token an
// alert is saved under and the token the router compares must come from the SAME function,
// or a CompanyAlert silently never matches. They now delegate \u2014 the local names are kept
// only because this file references them in several places.
const slugifyCompany = rawCompanySlug;
const canonicalCompanyRouteSlug = baseCompanySlug;

export function getJobBoardCompanyRoutePrefix(locale: Locale): string {
 switch (locale) {
 case 'en':
 return 'company';
 case 'de':
 return 'unternehmen';
 case 'fr':
 return 'entreprise';
 default:
 return 'azienda';
 }
}

export function buildCompanySearchSlug(company: string, companyKey: string | undefined, locale: Locale): string {
 return `${getJobBoardCompanyRoutePrefix(locale)}-${canonicalCompanyRouteSlug(company, companyKey)}`;
}

function companyRouteSlugCandidates(company: string, companyKey?: string): Set<string> {
 const out = new Set<string>();
 const canonical = canonicalCompanyRouteSlug(company, companyKey);
 const raw = slugifyCompany(company);
 if (canonical) out.add(canonical);
 if (raw) out.add(raw);
 if (canonical === 'lidl') {
 out.add('lidl-svizzera');
 out.add('lidl-svizzera-dl-ag');
 out.add('lidl-svizzera-logistica');
 }
 return out;
}

export function deriveLocalizedJobSlug(job: JobListing, locale: Locale): string {
 const explicit = String(job.slugByLocale?.[locale] || '').trim();
 if (explicit) return explicit;
 // When loaded from the slim locale index, slugByLocale is stripped but
 // the slug field is already flattened to the correct locale value.
 // Check it BEFORE falling through to the title-company-location derivation,
 // which can produce a different (wrong) slug when the company name differs
 // from the companyKey used during crawl-time slug generation.
 const canonical = String(job.slug || '').trim();
 if (canonical) return canonical;
 const localizedTitle = String(job.titleByLocale?.[locale] || job.title || '').trim();
 const fallback = slugifyJobPart(`${localizedTitle}-${job.company}-${job.location}`) || slugifyJobPart(localizedTitle);
 return fallback || '';
}

function matchesRouteSlug(job: JobListing, routeSlug: string): boolean {
 const target = String(routeSlug || '').trim();
 if (!target) return false;
 if (job.slug === target) return true;
 for (const locale of (['it', 'en', 'de', 'fr'] as const)) {
 if (deriveLocalizedJobSlug(job, locale) === target) return true;
 }
 // Legacy slug aliases (renamed active jobs), flat and locale-aware.
 // NB: records loaded from the slim locale index NO LONGER carry these fields
 // (build-plugins/shared/slimJobIndex.ts dropped them — they duplicated the
 // sharded slug map). Historic-slug resolution now happens BEFORE this call, by
 // mapping the route slug to the job's current slug via `aliasCanonical`; see
 // `selectedJob`. These two checks are kept as a defensive no-op for any caller
 // that still passes a full (non-slim) record — e.g. tests, or a future
 // per-canton shard payload built from data/jobs.json — and must not be read as
 // "the historic fallback happens here".
 if (job.previousSlugs?.includes(target)) return true;
 if (job.previousSlugsByLocale) {
 for (const arr of Object.values(job.previousSlugsByLocale)) {
 if (arr?.includes(target)) return true;
 }
 }
 return false;
}

export function parseCompanySlugFilter(initialJobSlug?: string, activeJobs?: JobListing[]): string | null {
 if (!initialJobSlug) return null;
 const prefixes = ['azienda-', 'company-', 'unternehmen-', 'entreprise-'];
 const hit = prefixes.find((p) => initialJobSlug.startsWith(p));
 if (!hit) return null;
 // If this slug directly matches an active job, the company name in the slug is a
 // coincidence (e.g. company "Azienda Multiservizi Bellinzona AMB" whose slug starts
 // with "azienda-"). Don't treat it as a company filter in that case.
 if (activeJobs?.some(j => matchesRouteSlug(j, initialJobSlug))) return null;
 const slug = initialJobSlug.slice(hit.length).trim();
 return slug || null;
}

/**
 * Parse a search landing slug unless it is also the canonical (or localized)
 * slug of an active job. Job titles can legitimately begin with `ricerca-`,
 * `search-`, `suche-`, or `recherche-`, so the reserved landing prefix is not
 * enough to identify the page once the board already knows the job record.
 */
export function parseJobRouteSearchFilter(initialJobSlug?: string, activeJobs?: JobListing[]): string | null {
 if (!initialJobSlug) return null;
 if (activeJobs?.some((job) => matchesRouteSlug(job, initialJobSlug))) return null;
 return parseSearchSlugFilter(initialJobSlug);
}

function getJobBoardLocationRoutePrefix(locale: Locale): string {
 switch (locale) {
 case 'en': return 'location';
 case 'de': return 'standort';
 case 'fr': return 'localite';
 default: return 'localita';
 }
}

function slugifyLocation(location: string): string {
 return String(location || '')
 .toLowerCase()
 .normalize('NFD')
 .replace(/[\u0300-\u036f]/g, '')
 .replace(/[^a-z0-9]+/g, '-')
 .replace(/^-+|-+$/g, '');
}

export function buildLocationSearchSlug(location: string, locale: Locale): string {
 return `${getJobBoardLocationRoutePrefix(locale)}-${slugifyLocation(location)}`;
}

function parseLocationSlugFilter(initialJobSlug?: string): string | null {
 if (!initialJobSlug) return null;
 const prefixes = ['localita-', 'location-', 'standort-', 'localite-'];
 const hit = prefixes.find((p) => initialJobSlug.startsWith(p));
 if (!hit) return null;
 const slug = initialJobSlug.slice(hit.length).trim();
 return slug || null;
}

export function shouldRestoreJobBoardListState(
 previousSlug?: string,
 nextSlug?: string,
 activeJobs?: JobListing[],
): boolean {
 const wasOnDetail = Boolean(
 previousSlug
 && !parseCompanySlugFilter(previousSlug)
 && !parseJobRouteSearchFilter(previousSlug, activeJobs)
 && !parseLocationSlugFilter(previousSlug)
 );
 const isBackToPlainList = !nextSlug;
 return wasOnDetail && isBackToPlainList;
}

function readSearchQueryFromUrl(): string {
 if (typeof window === 'undefined') return '';
 try {
 return parseJobListSearchQuery(new URLSearchParams(window.location.search));
 } catch {
 return '';
 }
}

/**
 * `window.__BRIDGE_TARGET_SLUG__` — written into the static HTML of a job
 * BRIDGE page (a URL that is one of the job's old slugs) by
 * build-plugins/jobsSeoPagesPlugin, carrying the job's CURRENT slug. Its mere
 * presence is the repo-wide marker for "this URL is a job page", which ~15 dist
 * validators also key off (e.g. scripts/validate-canonical.mjs).
 *
 * A module-level reader rather than a hook so the slug-filter parsers can
 * consult it from ANY position in the component — including the `searchQuery`
 * useState initializer, which runs before any hook declared further down.
 *
 * SCOPED TO THE PAGE THAT SHIPPED IT. The global is baked into the static HTML
 * of ONE bridge URL and is never updated (nor cleared) by SPA navigation, so
 * after a soft-navigation off that page it is stale. That staleness used to be
 * harmless — `companySlugFilter` took precedence over `selectedJob` — but now
 * that the filters short-circuit on `isBridgePage`, an uncleared global would
 * null out the NEW route's company/location/search filter and re-render the
 * previous job on, say, /cerca-lavoro-ticino/azienda-coop/. Honouring it only
 * while we are still on the originating pathname keeps it a first-paint signal.
 * Mirrors `seededJobMatchesSlug`, which guards __EXPIRED_JOB_DATA__ the same way
 * ("prevents stale window globals from a previous SPA navigation").
 *
 * Captured at module load: the chunk is evaluated during the document's initial
 * load, so this is the pathname the inline script belongs to. If it ever were
 * evaluated later, the global would simply be absent and the reader returns
 * undefined — resolution falls back to the shard path, which still resolves.
 *
 * Shared by every build-seeded global read in this file (`__BRIDGE_TARGET_SLUG__`,
 * `__JOB_SEED__`): they are all inline scripts belonging to ONE document, so
 * they are all valid under exactly the same condition.
 */
const SEEDED_GLOBALS_PATHNAME: string | null =
 typeof window !== 'undefined' ? window.location.pathname : null;

/** True while we are still on the page whose HTML carried the inline seeds. */
function onSeededDocument(): boolean {
 return typeof window !== 'undefined' && window.location.pathname === SEEDED_GLOBALS_PATHNAME;
}

function readBridgeTargetSlug(): string | undefined {
 if (!onSeededDocument()) return undefined;
 const value = (window as unknown as Record<string, unknown>).__BRIDGE_TARGET_SLUG__;
 return typeof value === 'string' && value ? value : undefined;
}

function readPageFromUrl(): number {
 if (typeof window === 'undefined') return 1;
 try {
 const params = new URLSearchParams(window.location.search || '');
 const p = parseInt(params.get('page') || '', 10);
 return p >= 1 ? p : 1;
 } catch {
 return 1;
 }
}

/**
 * Salary-range filter (issue #4307 scope item 3 — calculator's reverse
 * bridge: "Offerte nella tua fascia (±15%) in <cantone>"). `?salarioMin=`/
 * `?salarioMax=` are CHF annual figures; `max` is dropped (treated as
 * unset) unless it is a finite number >= `min`, so a malformed pair never
 * silently filters out every job.
 */
function readSalaryRangeFromUrl(): { min: number | null; max: number | null } {
 if (typeof window === 'undefined') return { min: null, max: null };
 try {
 const params = new URLSearchParams(window.location.search || '');
 const minRaw = parseInt(params.get('salarioMin') || '', 10);
 const maxRaw = parseInt(params.get('salarioMax') || '', 10);
 const min = Number.isFinite(minRaw) && minRaw > 0 ? minRaw : null;
 const max = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : null;
 return { min, max: (min !== null && max !== null && max >= min) ? max : null };
 } catch {
 return { min: null, max: null };
 }
}

/** Update URL query params, optionally creating a navigable search entry. */
type QueryHistoryMode = 'replace' | 'push';

/**
 * A URL restore has two possible owners for the in-feed refresh:
 * the deferred-query filter effect owns query changes, while this listener
 * owns page-only changes. Keeping the ownership exclusive prevents a query
 * restore from remounting the same placeholder twice in one pageview.
 */
export function shouldRefreshInfeedAdsOnUrlRestore(
 currentQuery: string,
 nextQuery: string,
 currentPage: number,
 nextPage: number,
): boolean {
 return currentQuery === nextQuery && currentPage !== nextPage;
}

function syncQueryParamsToUrl(
 updates: Record<string, string | null>,
 mode: QueryHistoryMode = 'replace',
) {
 if (typeof window === 'undefined') return;
 try {
 const params = new URLSearchParams(window.location.search || '');
 for (const [key, value] of Object.entries(updates)) {
 if (value === null || value === '') params.delete(key);
 else params.set(key, value);
 }
 const qs = params.toString();
 const newUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
 if (newUrl !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
 if (mode === 'push') window.history.pushState(window.history.state, '', newUrl);
 else window.history.replaceState(window.history.state, '', newUrl);
 }
 } catch { /* non-critical */ }
}

// normalizeSearchText extracted to services/textUtils.ts for reuse by personalizationScoring

function normalizeUrlForDedup(raw: string): string {
 const value = String(raw || '').trim();
 if (!value) return '';
 try {
 const u = new URL(value);
 u.hash = '';
 return `${u.origin}${u.pathname}${u.search}`.toLowerCase();
 } catch {
 return value.toLowerCase();
 }
}

export function buildListingDedupKey(job: JobListing): string {
 // Stable crawler-assigned id is the strongest dedup signal — preserves
 // distinct vacancies that share an ATS landing URL (e.g. Galenica's
 // `jobs.galenica.com/it/jobs/#job.id=NNNN`, where the job-id lives in
 // the hash and `normalizeUrlForDedup` strips it). Aligns with the
 // build-side dedup heuristic in `jobsSeoPagesPlugin.ts:dedupKey`.
 const id = String(job.id ?? '').trim();
 if (id) return `id|${id}`;
 const company = normalizeSearchText(job.company);
 const title = normalizeSearchText(sanitizeJobTitle(job.title));
 const location = normalizeSearchText(job.location);
 const url = normalizeUrlForDedup(job.url || '');
 const source = normalizeSearchText(job.source || '');
 if (url) return `url|${url}`;
 return `meta|${company}|${title}|${location}|${source}`;
}

function scoreListingJob(job: JobListing): number {
 let score = 0;
 const description = String(job.description || '').trim();
 if (description) score += Math.min(40, Math.floor(description.length / 120));
 if (job.salaryMin) score += 6;
 if (job.salaryMax) score += 3;
 if (job.canonicalContent?.byLocale) score += 8;
 if (job.slug || (job.slugByLocale && Object.keys(job.slugByLocale).length > 0)) score += 3;
 const ts = new Date(job.crawledAt || job.displayPostingDate || '').getTime();
 if (!Number.isNaN(ts)) score += Math.floor(ts / 1_000_000_000);
 return score;
}

export function dedupeJobsForListing(jobs: JobListing[]): JobListing[] {
 const byKey = new Map<string, { firstIndex: number; job: JobListing }>();
 const candidates: Array<{ firstIndex: number; job: JobListing }> = [];
 for (const [firstIndex, job] of jobs.entries()) {
 if (!hasReliableListingIdentity(job)) {
 candidates.push({ firstIndex, job });
 continue;
 }
 const key = buildListingDedupKey(job);
 const existing = byKey.get(key);
 if (!existing) {
 const candidate = { firstIndex, job };
 byKey.set(key, candidate);
 candidates.push(candidate);
 continue;
 }
 if (scoreListingJob(job) > scoreListingJob(existing.job)) existing.job = job;
 }
 return candidates.sort((a, b) => a.firstIndex - b.firstIndex).map(({ job }) => job);
}

const professionByJob = new WeakMap<object, string | null>();

/** Taxonomy match of the title, cached: the pool is re-scored on every job open. */
function jobProfession(job: JobListing): string | null {
 let profession = professionByJob.get(job);
 if (profession === undefined) {
  profession = matchProfessionTitle(job.title) ?? null;
  professionByJob.set(job, profession);
 }
 return profession;
}

/** 2 = same profession, 1 = same specific category, 0 = another trade. */
function similarTradeRank(source: JobListing, target: JobListing): 0 | 1 | 2 {
 const profession = jobProfession(source);
 if (profession && jobProfession(target) === profession) return 2;
 // `other` is the bucket of the unclassified, not a shared trade.
 return target.category === source.category && source.category !== 'other' ? 1 : 0;
}

function similarPlaceKey(job: JobListing): string {
 return normalizeCitySlug(String(job.location || '').split(',')[0]);
}

function isSamePlace(source: JobListing, target: JobListing): boolean {
 const place = similarPlaceKey(source);
 return !!place && similarPlaceKey(target) === place;
}

function isSameEmployer(source: JobListing, target: JobListing): boolean {
 const company = normalizeSearchText(source.company);
 return !!company && normalizeSearchText(target.company) === company;
}

/** Why a job was surfaced as "similar" to the currently-viewed job, in priority order. */
export type SimilarJobMatchReason = 'category' | 'location' | 'company' | 'other';

/**
 * Explains *why* a related job matched, mirroring the same trade/location/
 * company priority used by the scoring pass in computeSimilarJobs below
 * (`category` stands for both profession and category match). Used
 * for analytics attribution (job_match_similar_click).
 */
export function describeSimilarJobMatchReason(source: JobListing, target: JobListing): SimilarJobMatchReason {
 if (similarTradeRank(source, target) > 0) return 'category';
 if (isSamePlace(source, target)) return 'location';
 if (isSameEmployer(source, target)) return 'company';
 return 'other';
}

/**
 * "Similar jobs" cluster for one ad: the ad's own canton before any other;
 * inside it same trade first, then place, then employer. A job sharing none of
 * the three, or already past its `validThrough`, is left out: a shorter list
 * beats an arbitrary one. An unknown canton is no shared canton.
 *
 * Self-exclusion compares `buildListingDedupKey`, NOT raw `.id`: several
 * crawlers ship jobs with `id: undefined` (see scripts/lib/job-match-key.mjs,
 * #3411), and `dedupeJobsForListing` only guarantees uniqueness on the full
 * dedup key — not on `.id` alone. Comparing raw ids meant every other id-less
 * job in the pool got wrongly treated as "the same job" as an id-less selected
 * job, and silently excluded from that job's own similar-jobs list.
 */
export function computeSimilarJobs(source: JobListing, pool: JobListing[], limit = 6): JobListing[] {
 const sourceKey = buildListingDedupKey(source);
 const sourceCanton = resolveJobLinkCanton(source);
 const now = Date.now();
 const withScore = pool
 .filter((j) => j.slug && j.slug !== source.slug && buildListingDedupKey(j) !== sourceKey
  && !(Date.parse(j.validThrough || '') < now))
 .map((j) => {
 // Weights keep the order lexicographic: canton > trade > place > employer.
 const match = similarTradeRank(source, j) * 4
  + (isSamePlace(source, j) ? 2 : 0)
  + (isSameEmployer(source, j) ? 1 : 0);
 const sameCanton = match > 0 && sourceCanton !== AGGREGATE_KEY && resolveJobLinkCanton(j) === sourceCanton;
 const score = sameCanton ? match + 16 : match;
 const freshness = new Date(j.crawledAt || j.displayPostingDate).getTime();
 return { job: j, score, freshness };
 })
 .filter((x) => x.score > 0);
 return withScore
 .sort((a, b) => (b.score !== a.score ? b.score - a.score : b.freshness - a.freshness))
 .slice(0, limit)
 .map((x) => x.job);
}

/**
 * Active jobs offered on an expired ad. The archive record carries a free-text
 * `sector` and no category, so both are derived the way the active pool is.
 * `href` is the page the build emits: the job's own canton and locale slug.
 */
export function computeExpiredSimilarJobs(expired: ExpiredJob, pool: JobListing[], locale: Locale) {
 const source = {
  id: expired.id,
  slug: expired.slug,
  title: expired.title,
  company: expired.company,
  location: expired.addressLocality || expired.location || '',
  category: normalizeJobCategory(expired.sector, expired.title),
 } as JobListing;
 const candidates = pool.filter((j) => !isSpontaneousJob(j) && !expiredJobMatchesSlug(expired, j.slug || ''));
 return computeSimilarJobs(source, candidates).map((job) => ({
  id: job.id,
  category: job.category,
  slug: job.slug!,
  href: buildPath({
   activeTab: 'job-board' as any,
   jobBoardCanton: resolveJobCanton(job),
   jobSlug: deriveLocalizedJobSlug(job, locale),
  }, locale),
  title: job.title,
  titleByLocale: job.titleByLocale,
  company: job.company,
  companyKey: job.companyKey,
  companyDomain: job.companyDomain,
  url: job.url,
  location: job.location,
  // Same canton as `href`, so a tap and an opened link land on the same page.
  canton: resolveJobCanton(job),
  contract: job.sourceContract,
  postingDateSource: job.postingDateSource,
  datePosted: job.datePosted,
  postedDate: job.postedDate,
  firstSeenAt: job.firstSeenAt,
  crawledAt: job.crawledAt,
  salaryMin: job.salaryMin,
  salaryMax: job.salaryMax,
  currency: job.currency,
  salarySource: job.salarySource,
  featured: job.featured,
 }));
}

// NOTE: currently unreferenced elsewhere in this file (pre-existing —
// related-jobs uses computeSimilarJobs' field-based scoring, not query
// text). Kept in sync with the live matchers below so it's ready if a
// query-driven caller is wired up later.
function queryMatchesJob(job: JobListing, query: string, locale: Locale): boolean {
 const queryTokens = normalizeSearchText(query).split(' ').filter(Boolean);
 if (queryTokens.length === 0) return true;
 const description = job.descriptionByLocale?.[locale] ?? job.description;
 const localizedTitle = sanitizeJobTitle(localizedJobDisplayTitle(job, locale));
 const searchTitle = sanitizeJobTitle(jobSearchTitleText(job));
 // Profession-taxonomy synonyms (it/de/fr/en) so a query in one language
 // matches a job title written in another (e.g. "nurse" ↔ "Infermiera").
 const synonyms = professionSynonymText(localizedTitle);
 const haystack = normalizeSearchText(`${searchTitle} ${job.company} ${job.location} ${cantonSearchTokens(job.canton)} ${description} ${synonyms}`);
 return queryTokens.every((token) => haystack.includes(token));
}

const TICINO_QUICK_LOCATIONS = ['Lugano', 'Mendrisio', 'Bellinzona', 'Locarno', 'Chiasso']
  .map((label) => ({ value: label.toLowerCase(), label }));

/** Date-range facet → lookback window. Module-level because both the strict
 * tier and the build-seed tier derive their cutoff from it; inline copies would
 * be the same literal in two places. */
const DATE_RANGE_MS: Record<DateRange, number> = {
  all: 0,
  '24h': 24 * 60 * 60 * 1000,
  '3d': 3 * 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
};

type JobDateFields = Pick<JobListing, 'postedDate' | 'firstSeenAt' | 'datePosted' | 'postingDateSource'>;

type CachedJobDates = {
 postedAt: number;
 firstSeenAt: number;
};

// Date facets are evaluated once for every loaded job by each active result
// tier. Keep the parsed timestamps beside the stable JobListing object so a
// date-range change does not repeat Date parsing across the 13k-job fallback.
const jobDateCache = new WeakMap<object, CachedJobDates>();

function cachedJobDates(job: JobDateFields): CachedJobDates {
 const objectJob = job as object;
 const cached = jobDateCache.get(objectJob);
 if (cached) return cached;
 const parsed: CachedJobDates = {
  postedAt: firstParsableMs(resolveReportedPostingDate(job)),
  firstSeenAt: firstParsableMs(job.firstSeenAt),
 };
 jobDateCache.set(objectJob, parsed);
 return parsed;
}

/** Apply the publication-date meaning shared by every JobBoard result tier. */
export function isJobWithinDateRange(job: JobDateFields, cutoff: number): boolean {
 if (cutoff <= 0) return true;
 const jobDate = cachedJobDates(job).postedAt;
 return Number.isFinite(jobDate) && jobDate >= cutoff;
}

const NEW_JOB_MS = 72 * 60 * 60 * 1000;

/**
 * Newness follows first discovery, so a later recrawl cannot renew a listing.
 * A declared date, when there is one, must be recent too: «Nuovo» beside
 * «2315 giorni fa» is false however lately we found the listing.
 */
export function isJobNewAt(job: JobDateFields, now: number): boolean {
 const { firstSeenAt, postedAt } = cachedJobDates(job);
 return Number.isFinite(firstSeenAt) && now - firstSeenAt < NEW_JOB_MS
  // firstParsableMs gives 0 for a listing with no declared date.
  && (postedAt === 0 || now - postedAt <= NEW_DECLARED_MAX_DAYS * 86400000);
}

// --- Memoized JobCard to avoid re-renders on filter/sort ---
interface JobCardProps {
 job: JobListing;
 jobHref: string;
 salary: string | null;
 logo: string | null;
 isNew: boolean;
 postedLabel: string;
 locale: string;
 t: (key: string, params?: Record<string, string>) => string;
 onSelect: (job: JobListing, preserveJourney: boolean, tap: React.MouseEvent<HTMLAnchorElement>) => void;
 /** nav-v1 `ref` of the card link; undefined outside the `document` arm. */
 linkRef: typeof watchJobLink | undefined;
 /** Whether the job is in the visitor's saved list (#4466). */
 saved: boolean;
 /** Toggle save/unsave for this job. */
 onToggleSave: (job: JobListing) => void;
 /** Other publishers of the same ad, grouped into this card. */
 alsoFrom?: readonly string[];
}
const JobCard = React.memo(({ job, jobHref, salary, logo, isNew, postedLabel, locale, t, onSelect, linkRef, saved, onToggleSave, alsoFrom }: JobCardProps) => (
 <article
 key={job.id}
 className={`relative rounded-xl border p-3 sm:p-4 transition-colors min-h-[72px] ${
 job.featured
 ? 'border-warning-border bg-warning-subtle hover:border-warning'
 : 'border-edge bg-surface/50 hover:border-accent-border'
 }`}
 >
 {/* Save toggle: absolutely positioned (out of flow → zero CLS) with a
 matching pr-9 gutter reserved on the title block below so text never
 reflows under it. Sibling of the <a>, never nested inside it (a11y). */}
 <button
 type="button"
 onClick={() => onToggleSave(job)}
 aria-pressed={saved}
 aria-label={saved ? t('jobBoard.save.remove') : t('jobBoard.save.add')}
 className={`absolute top-1 right-1 z-10 inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg transition-colors ${
 saved ? 'text-accent' : 'text-muted hover:text-accent'
 }`}
 >
 <Bookmark className={`w-5 h-5 ${saved ? 'fill-current' : ''}`} aria-hidden="true" />
 </button>
 <a
 ref={linkRef}
 href={jobHref}
 onClick={(e) => onSelect(job, false, e)}
 className="block min-h-[44px] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
 >
 <div className="flex items-start gap-3">
 <div className="w-10 h-10 sm:w-14 sm:h-14 rounded-lg bg-surface-raised flex items-center justify-center overflow-hidden border border-edge shrink-0">
 {logo ? (
 <img src={logo} alt={`Logo ${job.company}`} className="w-7 h-7 sm:w-10 sm:h-10 object-contain" width={40} height={40} loading="lazy" onError={handleCompanyLogoError} />
 ) : (
 <span className="text-base sm:text-lg">{CATEGORY_EMOJI[job.category]}</span>
 )}
 </div>
 <div className="min-w-0 flex-1 pr-9">
 <h2 className="text-sm sm:text-base font-bold font-display text-heading leading-tight">
 {sanitizeJobTitle(localizedJobDisplayTitle(job, locale))}
 {job.featured && <Star className="inline-block w-3.5 h-3.5 ml-1.5 text-warning fill-warning" />}
 {job.featured && (
 <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 text-xs font-bold uppercase tracking-wide rounded-full bg-accent-subtle text-link align-middle">
 {t('jobBoard.sponsored')}
 </span>
 )}
 {isNew && (
 <span className="ml-1.5 sm:ml-2 inline-flex items-center gap-0.5 px-1.5 py-0.5 text-xs font-bold uppercase tracking-wide rounded-full bg-success-subtle text-success">
 <Sparkles className="w-2.5 h-2.5" />
 {t('jobBoard.badge.new')}
 </span>
 )}
 </h2>
 <p className="text-xs sm:text-sm text-subtle mt-0.5 line-clamp-2">
 {job.company} · {isMultiLocation(job.location) ? t('jobBoard.location.multiLocation') : formatJobLocation(job.location, job.canton, locale)}
 </p>
 {Boolean((job as any).copies && Array.isArray((job as any).copies) && (job as any).copies.length > 0) && (
 <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted">
 <span className="font-medium text-subtle">Altre sedi:</span>
 {((job as any).copies as Array<{ location?: string; canton?: string; city?: string }>).slice(0, 3).map((copy, cIdx) => (
 <span key={cIdx} className="px-1.5 py-0.5 rounded bg-surface-raised border border-edge font-medium">
 {copy.location || copy.canton || copy.city}
 </span>
 ))}
 {((job as any).copies as Array<unknown>).length > 3 && (
 <span className="text-accent font-semibold">+{((job as any).copies as Array<unknown>).length - 3}</span>
 )}
 </div>
 )}
 {alsoFrom && (
  <p data-testid="job-card-also-from" className="mt-1 text-xs text-muted">
   {t('jobBoard.sameAdAlsoFrom', { count: String(alsoFrom.length), companies: alsoFrom.join(', ') })}
  </p>
 )}
 {salary && (
 <span className="mt-1 inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-success">
 <Banknote className="w-3.5 h-3.5" />
 {salary}
 </span>
 )}
 </div>
 </div>

 <div className="mt-2 sm:mt-3 flex flex-wrap items-center gap-2 sm:gap-1.5 text-xs text-muted">
 <span className="inline-flex items-center gap-1">
 <MapPin className="w-3 h-3" />
 {isMultiLocation(job.location) ? t('jobBoard.location.multiLocation') : job.location}
 </span>
 {contractTranslationKey(job) && <span className="px-1.5 py-0.5 rounded bg-surface-raised text-subtle">
 {t(contractTranslationKey(job)!)}
 </span>}
 <span className="inline-flex items-center gap-1">
 <Clock className="w-3 h-3" />
 {postedLabel}
 </span>
 </div>
 </a>
 </article>
));
JobCard.displayName = 'JobCard';

/**
 * JobBoardRailShell — wraps a cerca-lavoro listing/editorial page view in the
 * same monetisation chrome the job-detail view already carries (#2948): a
 * desktop top leaderboard + the 3-column full-height side-rail grid (180px rails
 * @xl widening to 300px @xlw, half-page creatives only at xlw). Below xl it
 * collapses to a single column, so mobile/tablet layout is byte-identical to
 * before. Module-level (never defined inside render) so the persistent GPT rail
 * slots are not remounted as the visitor navigates between board views.
 *
 * The center column keeps its own `space-y-6` rhythm (the wrapped branch root),
 * so existing listing/editorial spacing is unchanged; the shell only adds the
 * banner above and the rail gutters beside it. Listing geometry stays reserved
 * after a rail reports empty: collapsing a desktop track after the first paint
 * reallocates its width to `min-w-0`, rewraps job cards, and records CLS.
 */
const JobBoardRailShell: React.FC<{ isDesktopLg: boolean; children: React.ReactNode; adContext?: HouseAdCreativeContext | null }> = ({ isDesktopLg, children, adContext }) => {
 const { onLeftEmptyResolved, onRightEmptyResolved, style: railStyle } = useRailGridCollapse({ collapseOnEmpty: false });
 return (
 <div
 className="space-y-6"
 data-ft-house-context={adContext?.source}
 data-ft-house-sector={adContext?.sector}
 data-ft-house-role={adContext?.role}
 data-ft-house-place={adContext?.place}
 >
 {isDesktopLg && (
 <AdSenseBanner
 adSlot={AD_SLOTS.JOBDETAIL_TOP_BANNER.slot}
 adFormat={AD_SLOTS.JOBDETAIL_TOP_BANNER.format}
 fullWidthResponsive={AD_SLOTS.JOBDETAIL_TOP_BANNER.fullWidthResponsive}
 />
 )}
 <div className={RAIL_GRID_CLASS_X} style={railStyle}>
 <aside className={RAIL_ASIDE_CLASS_X}>
 <Suspense fallback={null}><ArticleRailAdStack side="left" onEmptyResolved={onLeftEmptyResolved} /></Suspense>
 </aside>
 <div className="min-w-0">{children}</div>
 <aside className={RAIL_ASIDE_CLASS_X}>
 <Suspense fallback={null}><ArticleRailAdStack side="right" onEmptyResolved={onRightEmptyResolved} /></Suspense>
 </aside>
 </div>
 </div>
 );
};
JobBoardRailShell.displayName = 'JobBoardRailShell';

function readCurrentPageViewPath(): string {
 if (typeof window === 'undefined') return '';
 return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

/**
 * Every job-board section (all cantons, the Switzerland aggregator, every
 * locale) runs the rewarded treatment without an experiment (owner decision
 * 2026-09-26, which ends the control/assisted_application A/B there). Same
 * matcher as the click-only Offerwall gate, so "Candidati" opens the
 * Offerwall wherever the gate holds it.
 */
function isAlwaysRewardedApplicationSurface(): boolean {
 if (typeof window === 'undefined') return false;
 return isJobBoardSectionPathname(window.location.pathname);
}

function readAssistedApplicationOrderId(): string | null {
 if (typeof window === 'undefined') return null;
 const value = new URLSearchParams(window.location.search).get('assisted_application_order_id');
 return value && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
}

function isExternalApplicationJob(job: JobListing): boolean {
 if (resolveJobActionDestination(job).kind !== 'application') return false;
 const mode = (job as { applyMode?: string }).applyMode;
 return mode !== 'in_house' && mode !== 'forward_email';
}

interface InterruptibleDerivation<T> {
 value: T;
 pending: boolean;
}

type FeaturedFirstJobAccumulator = {
 featured: JobListing[];
 remaining: JobListing[];
 seenIds: Set<string> | null;
};

function createFeaturedFirstJobAccumulator(deduplicate: boolean): FeaturedFirstJobAccumulator {
 return {
  featured: [],
  remaining: [],
  seenIds: deduplicate ? new Set<string>() : null,
 };
}

function addFeaturedFirstJob(accumulator: FeaturedFirstJobAccumulator, job: JobListing): void {
 if (accumulator.seenIds) {
  if (accumulator.seenIds.has(job.id)) return;
  accumulator.seenIds.add(job.id);
 }
 (job.featured ? accumulator.featured : accumulator.remaining).push(job);
}

function finishFeaturedFirstJobs(accumulator: FeaturedFirstJobAccumulator): JobListing[] {
 return accumulator.featured.concat(accumulator.remaining);
}

function orderFeaturedFirstJobs(jobs: JobListing[]): JobListing[] {
 if (!jobs.some((job) => job.featured)) return jobs;
 return [...jobs.filter((job) => job.featured), ...jobs.filter((job) => !job.featured)];
}

/**
 * Build a complete derived value outside React's render task. A dependency
 * change cancels the old scan; only the result for the current revision can be
 * observed, so downstream fetch/SEO effects never consume a partial corpus.
 */
function useInterruptibleDerivation<TItem, TAccumulator, TResult>({
 items,
 enabled,
 emptyValue,
 createAccumulator,
 visit,
 finish,
}: {
 items: ReadonlyArray<TItem>;
 enabled: boolean;
 emptyValue: TResult;
 createAccumulator: () => TAccumulator;
 visit: (accumulator: TAccumulator, item: TItem, index: number) => boolean | void;
 finish: (accumulator: TAccumulator) => TResult;
}): InterruptibleDerivation<TResult> {
 const revision = useMemo(
  () => ({}),
  [items, enabled, createAccumulator, visit, finish],
 );
 const [settled, setSettled] = useState<{ revision: object | null; value: TResult }>(() => ({
  revision: null,
  value: emptyValue,
 }));

 useEffect(() => {
  if (!enabled) return;
  const scan = scheduleFrameBudgetedScan({
   items,
   createAccumulator,
   visit,
   finish,
   onComplete: (value) => {
    startTransition(() => setSettled({ revision, value }));
   },
  });
  return () => scan.cancel();
 }, [items, enabled, createAccumulator, visit, finish, revision]);

 const current = enabled && settled.revision === revision;
 return {
  value: current ? settled.value : emptyValue,
  pending: enabled && !current,
 };
}

/**
 * The gate's unified subscriber write. An enrolled jobgate visitor also gets
 * `variant: 'jobgate-v7:<arm>'` on the document (the readout's join key); the
 * consent fields still come from `unifiedEmailConsentInput`, unchanged. Not
 * enrolled (kill switch, timeout, bot bypass) → exactly `upsertUnifiedEmailSubscriber`.
 */
async function upsertJobGateSubscriber(
 db: Parameters<typeof upsertUnifiedEmailSubscriber>[0],
 input: Parameters<typeof upsertUnifiedEmailSubscriber>[1],
) {
 const variant = getJobGateSubscriberVariant(await currentJobGateAssignment());
 return variant
  ? upsertNewsletterSubscriber(db, { ...unifiedEmailConsentInput(input), variant })
  : upsertUnifiedEmailSubscriber(db, input);
}

function buildAssistedApplicationJobContext(
 job: JobListing,
 variant: AssistedApplicationVariant,
 copyVariant: AssistedApplicationCopyVariant,
 layoutVariant: AssistedApplicationLayoutVariant,
 layoutExperimentActive: boolean,
 priceVariant: AssistedApplicationPriceVariant,
 priceExperimentActive: boolean,
) {
 return {
  variant,
  jobId: String(job.id),
  companyId: String(job.companyKey || job.company || 'unknown'),
  copy_variant: copyVariant,
  ...(layoutExperimentActive ? { layout_variant: layoutVariant } : {}),
  ...(priceExperimentActive ? { price_variant: priceVariant } : {}),
 };
}

function isUnifiedCheckoutStartTrigger(value: unknown): boolean {
 return value === OFFERWALL_FIRST_UNIFIED_TRIGGER
  || value === 'unified_checkout_open'
  || value === 'unified_checkout_retry';
}

const JobBoard: React.FC<JobBoardProps> = ({
 onInitialContentReady,
 onBoardRequested,
 snapshotReleased = false,
 snapshotOwnsBody = false,
 onPostJob,
 initialJobSlug,
 locationSearch,
 initialFilterParams,
 onFilterParamsConsumed,
 onJobRouteChange,
 isLoggedIn = false,
 authUser = null,
 authLoading = false,
 onGoogleAuthRequired,
 onFacebookAuthRequired,
 onRequireAuth,
 enablePersonalization = false,
 enableApplicationIntentRanking = false,
 behaviorHydrationRevision = 0,
 userProfile = null,
 initialFilterCanton = null,
}) => {
 const { t, revision: translationRevision } = useTranslation();
 const [locale] = useLocale();
 const { variant: headlineVariant } = useAuthGateHeadlineVariant(locale, t('jobBoard.gate.title'));
 const killSwitches = useKillSwitches();
 // Keep crawlers and automated browsers on the canonical/original apply path:
 // do not fetch Remote Config, assign a paid/rewarded arm, or emit experiment
 // exposure for them. The explicit crawler predicate also grants public detail
 // access below; the broader bot predicate is intentionally limited to the
 // application experiment.
 const isCrawlerVisitor = useMemo(() => isCrawlerVisitorAgent(navigator.userAgent || ''), []);
 const isLikelyBotVisitor = useMemo(() => isLikelyBot(), []);
 const shouldBypassAssistedApplicationExperiment = isCrawlerVisitor || isLikelyBotVisitor;
 // jobgate: while enrolled, every gate event carries the round's id + arm;
 // otherwise the tags stay exactly the headline experiment's.
 const jobGate = useJobGateExperiment(shouldBypassAssistedApplicationExperiment);
 const gateVariant: string = jobGate.enrolled ? jobGate.arm : headlineVariant;
 const gateExperimentId = jobGate.enrolled ? JOBGATE_EXPERIMENT_ID : AUTHGATE_HEADLINE_EXPERIMENT_ID;
 const jobGateFailTags = jobGate.enrolled ? { variant: gateVariant, experimentId: gateExperimentId } : {};
 const alwaysRewardedApplicationSurface = isAlwaysRewardedApplicationSurface();
 const {
  variant: configuredAssistedApplicationVariant,
  ready: configuredAssistedApplicationVariantReady,
 } = useAssistedApplicationVariant(
  !alwaysRewardedApplicationSurface && !shouldBypassAssistedApplicationExperiment,
 );
 // The approved "Delega completa" copy stays identical in all layout arms.
 const assistedApplicationCopyVariant: AssistedApplicationCopyVariant = 'handled_for_you';
 const {
  variant: assistedApplicationLayoutVariant,
  ready: assistedApplicationLayoutVariantReady,
  active: assistedApplicationLayoutExperimentActive,
 } = useAssistedApplicationLayoutVariant(!shouldBypassAssistedApplicationExperiment);
 const {
  provider: assistedApplicationPaymentProvider,
  ready: assistedApplicationPaymentProviderReady,
 } = useAssistedApplicationPaymentProvider(!shouldBypassAssistedApplicationExperiment);
 const {
  variant: assistedApplicationPriceVariant,
  ready: assistedApplicationPriceVariantReady,
  active: assistedApplicationPriceExperimentActive,
 } = useAssistedApplicationPriceVariant(!shouldBypassAssistedApplicationExperiment);
 const assistedApplicationVariant = shouldBypassAssistedApplicationExperiment
  ? 'control'
  : alwaysRewardedApplicationSurface
  ? (killSwitches.rewardedApplicationAd ? 'control' : 'rewarded_ad')
  : configuredAssistedApplicationVariant;
 const unifiedAssistedCheckout = assistedApplicationVariant === 'assisted_application'
  && assistedApplicationLayoutVariant === 'variant_7'
  && !assistedApplicationLayoutExperimentActive
  && assistedApplicationPaymentProviderReady
  && assistedApplicationPaymentProvider === 'sumup';
 const sumUpSheetCheckout = assistedApplicationVariant === 'rewarded_ad'
  && assistedApplicationPaymentProviderReady
  && assistedApplicationPaymentProvider === 'sumup';
 const payOnSubmissionFlag = useAssistedApplicationPayOnSubmission(unifiedAssistedCheckout || sumUpSheetCheckout);
 const assistedApplicationJobContext = (job: JobListing, variant: AssistedApplicationVariant) => (
  buildAssistedApplicationJobContext(
   job,
   variant,
   assistedApplicationCopyVariant,
   assistedApplicationLayoutVariant,
   assistedApplicationLayoutExperimentActive,
   assistedApplicationPriceVariant,
   priceExperimentShown,
  )
 );
 const assistedApplicationJobDetails = (job: JobListing): AssistedApplicationJobDetails => ({
  location: String(job.location || '').trim()
   ? (isMultiLocation(job.location) ? t('jobBoard.location.multiLocation') : formatJobLocation(job.location, job.canton, locale))
   : null,
  salary: formatSalary(job, locale),
  contract: contractTranslationKey(job) ? t(contractTranslationKey(job)!) : null,
  description: String(job.descriptionByLocale?.[locale] ?? job.description ?? '').trim(),
 });
 // Paid offer as the fallback of an Offerwall that could not load
 // (owner decision 2026-09-29), only on the rewarded job-board surface.
 const offerwallPaidFallbackEnabled = useOfferwallPaidFallback(
  alwaysRewardedApplicationSurface && !shouldBypassAssistedApplicationExperiment,
 );
 const boardSingleScreenEnabled = useAssistedApplicationBoardSingleScreen();
 const boardSingleScreen = boardSingleScreenEnabled === true && sumUpSheetCheckout && offerwallPaidFallbackEnabled;
 const assistedApplicationVariantReady = (shouldBypassAssistedApplicationExperiment
  || alwaysRewardedApplicationSurface
  || configuredAssistedApplicationVariantReady)
  && (shouldBypassAssistedApplicationExperiment
   || (assistedApplicationLayoutVariantReady && assistedApplicationPriceVariantReady));
 // Hold the detail skeleton (not the auth gate) while a newsletter autologin is
 // exchanging — the visitor is about to be signed in; flashing the gate is noise.
 const newsletterAutologinInFlight = useNewsletterAutologinInFlight();
 const nav = useNavigation();
 const pageSize = 10;
 // Runtime kill-switches for the "Strumenti correlati" sidebar cross-links.
 // Toggle via Firebase Remote Config — each `<li>` respects its own flag.
 const adExperimentActive = !killSwitches.adInfeedExperiment;
 const adExperimentVariant = isInfeedAdExperimentSurface(initialFilterCanton)
 ? resolveInfeedAdVariant(initialFilterCanton, { active: adExperimentActive })
 : undefined;
 // Collapses the 300px xlw rail gutter (both auth-gate and job-detail views
 // below) when ArticleRailAdStack resolves an all-empty verdict per side —
 // shared with JobOrphanView/JobExpiredView/BlogArticles (issue 4830).
 const { onLeftEmptyResolved, onRightEmptyResolved, style: railStyle } = useRailGridCollapse({ collapseOnEmpty: false });

 // Canton-aware {canton}/{cantonPrep} interpolation params for the H1,
 // subtitle and CTAs. Derived from the URL-driven `initialFilterCanton`
 // (e.g. 'BASILEA', 'ZH', '_AGGREGATE_') so a per-canton page renders its
 // own canton name instead of always defaulting to "Ticino". Null/legacy TI
 // → 'TI', preserving the existing Ticino copy on the legacy hub.
 const cantonI18n = useMemo(
 () => getCantonI18nParams(initialFilterCanton || 'TI'),
 // eslint-disable-next-line react-hooks/exhaustive-deps
 [initialFilterCanton, locale],
 );

 /**
  * The pathname the build-injected inline scripts belong to, read during render
  * so it is the post-navigation value on the render a navigation triggers.
  *
  * Both seeds below key their memo on it, because both their guards compare
  * PATHNAMES. A coarser key (the route slug) can stay equal across two
  * different pathnames — `/cerca-lavoro-ticino/ricerca-X/` and
  * `/cerca-lavoro-svizzera/ricerca-X/` are different pages with the same slug,
  * and some slugs really do exist in both families — which leaves the guard
  * unreachable and pins the previous page's seed on screen.
  */
 const seedPathname = typeof window === 'undefined' ? '' : window.location.pathname;

 // Build-injected slim record for THIS active job-detail page (window.__JOB_SEED__),
 // or null on board pages / SPA navigation. Read once per mount.
 // The dep is NOT `[]`: the guard inside readSeededJob is inert unless the memo
 // actually re-runs after a soft-navigation (same reason as bridgeTargetSlug
 // below). At mount the pathname matches, so the seeded first paint is
 // unchanged; only later routes correctly see null.
 //
 // It is the PATHNAME rather than `initialJobSlug` (PR #5328's original key) for
 // the same reason the cluster seed below uses it: the guard compares pathnames,
 // so a key that can stay equal across two different pathnames leaves the guard
 // unreachable and pins a stale seed. Keying on what the guard actually tests
 // makes the two impossible to drift apart.
 const seededJob = useMemo(() => readSeededJob(), [seedPathname]);
 // Seed the jobs array so `selectedJob` resolves on the first frame — no orphan
 // flash, no wait on the ~1.2 MB (gzip) slim index. The full index load below
 // replaces this array; `finalize` re-applies any detail fetched meanwhile and
 // keeps the seed if the loaded shard doesn't contain it (clobber-proof).
 /**
  * Build-computed result set for a related-search cluster landing. The page's
  * static HTML lists jobs this SPA cannot re-find: the emitter matches against
  * the job DESCRIPTION, the slim index this board loads carries none (measured:
  * 30 jobs printed, 6 surviving the client matcher, and the losses are
  * on-intent). Rather than recompute a worse answer, take the one the build
  * already published. Same `[initialJobSlug]` dep as `seededJob`: the inline
  * script belongs to ONE document and must go stale on a soft navigation —
  * `readClusterSearchSeed` re-checks the pathname it was emitted for.
  */
 const clusterSeed = useMemo(
   () => (seedPathname ? readClusterSearchSeed(seedPathname) : null),
   [seedPathname],
 );
 const clusterSeedJobs = useMemo<JobListing[]>(
   () => (clusterSeed ? dedupeJobsForListing(clusterSeed.j.map((raw) => normalizeIncomingJob(raw))) : []),
   [clusterSeed],
 );
 // Seeded into `jobs` too (not just into the result list) so the first frame
 // can resolve a card the user clicks before any shard has landed.
 const [jobs, setJobs] = useState<JobListing[]>(() => (seededJob ? [seededJob] : clusterSeedJobs));
 // Cross-canton fallback pool: the locale-wide unscoped corpus loaded by
 // `loadLegacyLocaleJobs` BEFORE `scopeJobsToCanton` narrows it. When a
 // canton-scoped search yields zero strict+OR matches we re-run the OR-match
 // against this pool (minus already-scoped IDs) so users on a cluster URL
 // always see something — e.g. `/cerca-lavoro-basilea/ricerca-genitori-...`
 // with no in-canton match surfaces matches from other cantons under a
 // "no in-canton results" banner. Populated only via the legacy path; when
 // shards land it'll need a separate aggregator fetch (deferred).
 const [unscopedJobs, setUnscopedJobs] = useState<JobListing[]>([]);
 // Tier 4 (cross-locale) pool: lazily loaded slim indexes for the locales the
 // user is NOT currently browsing. Activates only when Tiers 1-3 all return
 // zero so the search box never returns "0 risultati" while jobs in other
 // locale corpora (DE/FR/EN titles for the same canton) would have matched.
 // Same slug + canonical job id across locale shards, so the displayed result
 // is the IT-locale record when available (see crossLocaleFetchAttempted).
 const [crossLocaleJobs, setCrossLocaleJobs] = useState<JobListing[]>([]);
 const crossLocaleFetchAttempted = useRef(false);
 // Company-hub broadening: when a company-filtered URL (e.g.
 // /cerca-lavoro-ticino/azienda-grace-la-margna-st-moritz/) has zero matches
 // in the canton-scoped shard — because the employer's HQ is in another
 // canton (Grace La Margna → GR) — we lazy-load the locale-wide pool so the
 // company-broadening tier can surface its openings Switzerland-wide instead
 // of rendering the empty-state. One-shot per mount.
 const companyBroadenFetchAttempted = useRef(false);
 // Search-broaden: when a canton-scoped SEARCH yields a thin in-canton set
 // (< BROADEN_BELOW) we lazy-load the locale-wide pool so the cross-canton tier
 // can fill the page. Closes the gap left by `unscopedJobs` (populated only via
 // the legacy path) for the healthy-shard search case. Track attempts per
 // (locale, query): a new thin query or locale must not inherit the terminal
 // state of the pair that was visible when the previous request started.
 const searchBroadenAttemptedQueries = useRef<Set<string>>(new Set());
 // The pool is query-independent. Share the in-flight request across rapid
 // query changes so the per-query correctness guard does not create duplicate
 // downloads while the user is typing.
 const searchBroadenPoolPromiseRef = useRef<{
   locale: Locale;
   promise: Promise<JobListing[] | null>;
 } | null>(null);
 // A canton-scoped thin search must finish its same-locale pool attempt before
 // Tier 4 decides that the query is empty. This is the (locale, query) pair
 // whose attempt has reached a terminal state, not a mount-wide boolean.
 const [searchBroadenSettledQueries, setSearchBroadenSettledQueries] = useState<ReadonlySet<string>>(() => new Set());
 const [jobsLoading, setJobsLoading] = useState(true);
 // In-flight count of the lazy broaden / cross-locale fallback fetches. A thin
 // canton-scoped search/company page reads `filteredJobs.length === 0` after the
 // initial index loads, then bumps to the real count once these pools land — so
 // while any are pending we show a loading state instead of the "0 / no results"
 // flash. Incremented when a fetch starts, decremented when it settles.
 const [pendingFallbacks, setPendingFallbacks] = useState(0);
 // True until the AUTHORITATIVE full job index has landed. On aggregate / TI
 // routes a tiny first-page slim payload paints early (jobsLoading flips false)
 // for a fast LCP. For a SEARCH/company view that provisional payload yields a
 // misleading count + fallback banner (e.g. "1 offerta", then "0", then "34")
 // before the real shard replaces it. The effect-level first-paint skip can miss
 // this on SSG hydration (the load effect runs before `searchQuery` syncs from
 // the slug), so we ALSO suppress at render: while this is true a search/company
 // view shows the loading skeleton instead of the provisional count + cards.
 const [fullLoadPending, setFullLoadPending] = useState(true);
 // The catalogue did not arrive: the first page stays, and `fullLoadPending`
 // with it (its jobs are not the count), until the reader asks again.
 const [catalogLoadFailed, setCatalogLoadFailed] = useState(false);
 const [catalogAttempt, setCatalogAttempt] = useState(0);
 const [jobBoardInteractionObserved, setJobBoardInteractionObserved] = useState(false);
 // Read once: `innerWidth` forces a layout each time, here at every render.
 const [openedNarrow] = useState(() => typeof window !== 'undefined' && shouldWaitForJobBoardLcp(window.innerWidth));
 const deferJobBoardCatalogUntilInteraction = typeof window === 'undefined'
  || openedNarrow;
 const jobBoardInteractionSeenRef = useRef(false);
 const catalogInteractionGestureRef = useRef(false);
 const catalogInteractionReleaseCancelRef = useRef<(() => void) | null>(null);
 const noteJobBoardInteraction = useCallback(() => {
  if (jobBoardInteractionSeenRef.current) return;
  jobBoardInteractionSeenRef.current = true;
  catalogInteractionReleaseCancelRef.current = scheduleAfterPaintOpportunity(() => {
   catalogInteractionReleaseCancelRef.current = null;
   setJobBoardInteractionObserved(true);
  });
 }, []);
 useEffect(() => () => {
  catalogInteractionReleaseCancelRef.current?.();
  catalogInteractionReleaseCancelRef.current = null;
 }, []);
 useEffect(() => {
  if (snapshotReleased) noteJobBoardInteraction();
 }, [snapshotReleased, noteJobBoardInteraction]);
 // The national catalogue is megabytes: on a phone, while the static listing
 // holds the page, whoever only reads it would pay for a board never shown.
 const catalogAwaitsReader = snapshotOwnsBody && deferJobBoardCatalogUntilInteraction && !jobBoardInteractionObserved;
 const catalogAwaitsReaderRef = useRef(catalogAwaitsReader);
 const releaseCatalogDemandRef = useRef<(() => void) | null>(null);
 // The running load is waiting for the reader: the jobs are the first page alone.
 const [catalogHeld, setCatalogHeld] = useState(false);
 // Through a ref: as a dependency of the load effect it would restart the load.
 useEffect(() => {
  catalogAwaitsReaderRef.current = catalogAwaitsReader;
  if (!catalogAwaitsReader) releaseCatalogDemandRef.current?.();
 }, [catalogAwaitsReader]);
 useEffect(() => {
  // Not the static snapshot: who scrolls or taps it is reading it, and putting
  // the board (another, shorter list) in its place lost where they were.
  const interactionSurface = '#main-content';
  const interactionControl = 'input, select, textarea, nav button, [role="group"] button, [data-job-board-filter-control]';
  const onIntent = (event: Event): void => {
   if (!event.isTrusted) return;
   const target = event.target;
   const activeElement = document.activeElement;
   const targetElement = target instanceof Element ? target : null;
   // Il riquadro fisso degli avvisi sta dentro #main-content ma non è la bacheca.
   if (targetElement?.closest('[data-bottom-prompt]')) return;
   const activeBoardControl = activeElement instanceof Element
    && activeElement.closest(interactionSurface)
    && activeElement.closest(interactionControl);
   if (event.type === 'pointerdown' || event.type === 'touchstart') {
    if (targetElement?.closest(interactionSurface)) {
     catalogInteractionGestureRef.current = true;
     noteJobBoardInteraction();
    }
    return;
   }
   if (event.type === 'scroll') {
    const pageScroll = (target === document || target === document.documentElement)
     && document.querySelector(interactionSurface);
    // Lighthouse and programmatic scroll restoration can emit trusted document
    // scroll events. They are not proof that a reader asked for the full
    // catalog, so only a preceding user gesture may release it through scroll.
    if (catalogInteractionGestureRef.current
     && (targetElement?.closest(interactionSurface) || pageScroll)) noteJobBoardInteraction();
    return;
   }
   if (event.type === 'wheel') {
    if (targetElement?.closest(interactionSurface)) {
     catalogInteractionGestureRef.current = true;
     noteJobBoardInteraction();
    }
    return;
   }
   if (event.type === 'touchmove') {
    if (catalogInteractionGestureRef.current && targetElement?.closest(interactionSurface)) {
     noteJobBoardInteraction();
    }
    return;
   }
   if (targetElement?.closest(interactionSurface)
    && targetElement.closest(interactionControl)) {
    noteJobBoardInteraction();
    return;
   }
   if (event.type === 'keydown' && activeBoardControl) noteJobBoardInteraction();
  };
  // The browser's `userActivation.hasBeenActive` flag is page-wide and also remains
  // true after unrelated activation. It cannot prove that the reader asked
  // for the full job catalog; Lighthouse can observe that flag before the
  // static snapshot's LCP has settled. Only events targeted at the board (or
  // an already-active board filter) may release the deferred shard.
  const eventTypes = ['pointerdown', 'touchstart', 'keydown', 'wheel', 'touchmove', 'scroll', 'focusin'] as const;
  for (const type of eventTypes) document.addEventListener(type, onIntent, { capture: true, passive: true });
  return () => {
   for (const type of eventTypes) document.removeEventListener(type, onIntent, { capture: true });
  };
 }, [noteJobBoardInteraction]);
 // Flips true only once the terminal cross-locale (Tier 4) fallback has fully
 // settled — i.e. AFTER its fetch + the (heavy, ~2s) parse/dedup of the en/de/fr
 // indexes AND `setCrossLocaleJobs`. Set in the same batch as the results, so
 // there is never a frame where it reads "settled" while the 0-result count is
 // still stale. A 0-result search holds the skeleton until this is true instead
 // of flashing "0 / no results" during the cross-locale processing window.
 const [crossLocaleSettled, setCrossLocaleSettled] = useState(false);
 // Flips true once the company-hub broadening (Tier 3.5) fallback has fully
 // settled — i.e. AFTER the locale-wide pool fetch + parse/dedup AND
 // `setUnscopedJobs`. Same batching guarantee as `crossLocaleSettled`: set in
 // the same batch as the results so there is never a frame where it reads
 // "settled" while the 0-result count is still stale. A company-only view (no
 // search) holds the skeleton until this is true instead of flashing "0 / no
 // results" during the pool-processing window.
 const [companyBroadenSettled, setCompanyBroadenSettled] = useState(false);
 const [enrichmentLoading, setEnrichmentLoading] = useState(false);
 // listend-v1: ask for the arm while the jobs load, so the list end never waits for it.
 useEffect(() => {
 void prepareJobListEndArm();
 }, []);
 // FRO-353: Feature flag for Job Alerts (controlled via Firebase Remote Config)
 const [enableJobAlerts, setEnableJobAlerts] = useState(false);
 const returnVisitAlertRequestHandledRef = useRef(false);
 useEffect(() => {
 resilientImport(() => import('@/services/firebase'), (m) => typeof m.getConfigValue === 'function').then(({ getConfigValue }) =>
 getConfigValue('ENABLE_JOB_ALERTS').then((v) => setEnableJobAlerts(v === 'true'))
 ).catch(() => {});
 }, []);
 // Job-detail alert prompt: gentle 1-tap subscription when a logged-in user
 // opens a single job detail. Post-auth prompts were removed 2026-05-19
 // (88% dismiss rate · 0 conversions in 30 days → dead weight); the
 // job-detail surface is now the only conversion path beyond the inline form.
 const [jobDetailPromptVisible, setJobDetailPromptVisible] = useState(false);
 // Post-apply in-page state (issues #5040 / #5039). `handleApply` hands the
 // user off to the employer's ATS in a NEW TAB and, until now, changed nothing
 // on our page: the visitor came back to a page that looked exactly as they had
 // left it, with no record that they had applied. That is also why PostHog
 // classified the apply click as a `$dead_click` — its heuristic calls a click
 // dead when no DOM mutation / scroll / selection follows within 2.5s, and a
 // `window.open` produces none. 805 of 1890 dead clicks over 14d (42.6%) carry
 // `$dead_click_visibility_changed_timeout`, the signature of exactly this
 // "click backgrounded the tab" pattern, and "Candidati" is the single largest
 // own-app cluster. Rendering real confirmation is the honest fix: the user
 // gets feedback, and the click stops being dead because the page genuinely
 // responded.
 const [appliedJobId, setAppliedJobId] = useState<string | null>(null);
 const [assistedApplicationJob, setAssistedApplicationJob] = useState<JobListing | null>(null);
 // «Candidature spontanee»: off by default; while off nothing of it is rendered or loaded.
 const spontaneousApplicationsEnabled = useSpontaneousApplicationsEnabled();
 const [hasSpontaneousEntry] = useState(() => typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).has('spontanea'));
 const [assistedOfferSource, setAssistedOfferSource] = useState<'experiment' | 'offerwall_fallback' | 'spontaneous'>('experiment');
 const spontaneousOfferAvailable = assistedApplicationVariant === 'assisted_application'
  || assistedApplicationVariant === 'rewarded_ad';
 const spontaneousOfferOpen = assistedOfferSource === 'spontaneous' && spontaneousOfferAvailable;
 const rewardedFallbackOffer = assistedApplicationVariant === 'rewarded_ad' && assistedOfferSource === 'offerwall_fallback';
 const assistedOfferAvailable = assistedApplicationVariant === 'assisted_application' || rewardedFallbackOffer || spontaneousOfferOpen;
 const boardFallbackSingleScreen = boardSingleScreen && (rewardedFallbackOffer || spontaneousOfferOpen)
  && Boolean(assistedApplicationJob);
 const [rewardedApplicationJob, setRewardedApplicationJob] = useState<JobListing | null>(null);
 // The open rewarded offer resumes a click after the Offerwall recovery reload.
 const [rewardedApplicationResumed, setRewardedApplicationResumed] = useState(false);
 // The resumed click already holds the access: the offer shows only its
 // "open" card, since no click activation survives the reload. A held tap that
 // cannot open the employer any more (openEmployer) gets the same card, in
 // every variant; the ref is the surface its click counts.
 const [rewardedApplicationOpenCardOnly, setRewardedApplicationOpenCardOnly] = useState(false);
 const openCardSurfaceRef = useRef('rewarded_application_entitlement');
 // The resumed click had already taken the free path of the paid choice: it
 // goes straight to the Offerwall, and a failure never brings the choice back.
 const [rewardedApplicationFreeChosen, setRewardedApplicationFreeChosen] = useState(false);
 // The open offer's candidate asked to pay (measure only: a later close is not a dismissal).
 const assistedPaidChosenRef = useRef(false);
 // The reason of a direct hand-off (no ad, paid fallback off) whose new tab
 // waits for a click or a confirmation: the offer's "open" card opens it.
 const rewardedDirectHandoffReasonRef = useRef<string | null>(null);
 // The open rewarded offer already counted its exit towards the employer.
 const rewardedExitCountedRef = useRef(false);
 // Synchronous twin of the two application offers' state: a double click on
 // "Candidati" runs handleApply twice before React re-renders, and the second
 // run must not emit a second apply/offer event pair (or a second rewarded
 // request) for the same gesture.
 const applicationOfferOpenRef = useRef(false);
 useEffect(() => {
  if (!rewardedApplicationJob && !assistedApplicationJob) applicationOfferOpenRef.current = false;
 }, [assistedApplicationJob, rewardedApplicationJob]);
 useEffect(() => {
  if (!rewardedApplicationJob && !assistedApplicationJob) assistedPaidChosenRef.current = false;
 }, [assistedApplicationJob, rewardedApplicationJob]);
 useEffect(() => {
  if (!rewardedApplicationJob) {
   setRewardedApplicationResumed(false);
   setRewardedApplicationOpenCardOnly(false);
   setRewardedApplicationFreeChosen(false);
   openCardSurfaceRef.current = 'rewarded_application_entitlement';
   rewardedDirectHandoffReasonRef.current = null;
   rewardedExitCountedRef.current = false;
  }
 }, [rewardedApplicationJob]);
 const [assistedCheckoutBusy, setAssistedCheckoutBusy] = useState(false);
 const [assistedCheckoutError, setAssistedCheckoutError] = useState<string | null>(null);
 const boardCheckoutAutoStartRef = useRef<string | null>(null);
 const unifiedCheckoutAutoStartRef = useRef<string | null>(null);
 const assistedCheckoutRequestVersionRef = useRef(0);
 const assistedCheckoutInFlightRef = useRef(false);
 const [sumUpPayment, setSumUpPayment] = useState<{
  jobId: string;
  requestVersion: number;
  checkoutId: string;
  orderId: string;
  successUrl: string;
  /** `choose_paid` went out with the tap that started this checkout: the form does not repeat it. */
  choiceCounted: boolean;
  /** What the order asks, as the server answered: it may be less than today's price. */
  amountCents: number;
  initiation: AssistedCheckoutInitiation;
  /** The request that opened the order, repeated to promote an automatic one (same identity, same order). */
  input: AssistedApplicationCheckoutInput;
  user: { uid?: string; getIdToken: () => Promise<string> };
  eventContext: ReturnType<typeof buildAssistedApplicationJobContext> & { price_eur_cents: number };
 } | null>(null);
 // «Accedi e paga» (services/assistedApplicationAuthResume.ts): the job whose offer reopened after the
 // sign-in, and the way to pay that was chosen before it.
 const assistedResumeJobRef = useRef<string | null>(null);
 const assistedResumeOptionRef = useRef<'on_submission' | null>(null);
 const assistedSignInRef = useRef(false);
 const [assistedSignInBusy, setAssistedSignInBusy] = useState(false);
 const assistedChoiceReportedRef = useRef(new Set<string>());
 const assistedPromotedOrdersRef = useRef(new Set<string>());
 const [assistedCheckoutRedirect, setAssistedCheckoutRedirect] = useState<{ jobId: string; url: string; amountCents: number } | null>(null);
 const [sumUpPaymentBusy, setSumUpPaymentBusy] = useState(false);
 const [exitQuestionRequested, setExitQuestionRequested] = useState(false);
 const checkoutNavigationStartedRef = useRef(false);
 const [sumUpPaymentDismissed, setSumUpPaymentDismissed] = useState(false);
 const [sumUpPaymentRecoveryStatus, setSumUpPaymentRecoveryStatus] = useState<'idle' | 'checking' | 'pending'>('idle');
 const [sumUpPaymentExpiredCheckoutId, setSumUpPaymentExpiredCheckoutId] = useState<string | null>(null);
 const [sumUpPaymentWidgetResetKey, setSumUpPaymentWidgetResetKey] = useState(0);
 const sumUpPaymentRecoveryStatusRef = useRef<'idle' | 'checking' | 'pending'>('idle');
 const sumUpPaymentSubmissionLockRef = useRef(false);
 const hasUnresolvedPayment = useCallback(() => sumUpPaymentSubmissionLockRef.current
  || sumUpPaymentRecoveryStatusRef.current !== 'idle'
  || checkoutNavigationStartedRef.current, []);
 const sumUpPaymentWidgetResetKeyRef = useRef(0);
 const sumUpPaymentResponseTimeoutRef = useRef<number | null>(null);
 const clearSumUpPaymentResponseTimeout = useCallback(() => {
  if (sumUpPaymentResponseTimeoutRef.current === null) return;
  window.clearTimeout(sumUpPaymentResponseTimeoutRef.current);
  sumUpPaymentResponseTimeoutRef.current = null;
 }, []);
 const updateSumUpPaymentRecoveryStatus = useCallback((status: 'idle' | 'checking' | 'pending') => {
  sumUpPaymentRecoveryStatusRef.current = status;
  setSumUpPaymentRecoveryStatus(status);
 }, []);
 const advanceSumUpPaymentWidgetResetKey = useCallback(() => {
  const next = sumUpPaymentWidgetResetKeyRef.current + 1;
  sumUpPaymentWidgetResetKeyRef.current = next;
  setSumUpPaymentWidgetResetKey(next);
 }, []);
 const sumUpPaymentRecoveryRequestRef = useRef(0);

 // The amount of the order now open, if any: the window names that one, not today's price.
 const openOrderAmountCents = sumUpPayment?.amountCents ?? assistedCheckoutRedirect?.amountCents;
 const openOrderAmountRef = useRef(openOrderAmountCents);
 openOrderAmountRef.current = openOrderAmountCents;
 // Two ways to pay on the same order: the immediate-payment checkout above, or a 0 € card registration (charged after sending).
 const [assistedPayOption, setAssistedPayOption] = useState<AssistedApplicationPaymentOption>('now');
 const [cardSetup, setCardSetup] = useState<{ orderId: string; checkoutId: string; amountCents?: number } | null>(null);
 const [cardSetupFailed, setCardSetupFailed] = useState(false);
 const [cardSetupExpiredCheckoutId, setCardSetupExpiredCheckoutId] = useState<string | null>(null);
 const [payLaterBlock, setPayLaterBlock] = useState<PayOnSubmissionBlock | null>(null);
 // The four price presentations compare «pay now» with «pay once it is sent»: without the second on offer every
 // arm reads the plain price, and no event is attributed to an arm.
 const payLaterShown = (unifiedAssistedCheckout || sumUpSheetCheckout) && payOnSubmissionFlag.enabled && !payLaterBlock;
 const priceExperimentShown = assistedApplicationPriceExperimentActive && payLaterShown;
 const assistedApplicationPriceEventContext = priceExperimentShown
  ? { price_variant: assistedApplicationPriceVariant }
  : {};
 // What the card of the open order will be charged, as the server answered to its registration.
 const openOrderLaterAmountCents = cardSetup && cardSetup.orderId === sumUpPayment?.orderId ? cardSetup.amountCents : undefined;
 const sheetPaymentPrices = useAssistedApplicationPaymentPrices(assistedApplicationPriceVariant, sumUpSheetCheckout && priceExperimentShown, {
  payLaterShown: sumUpSheetCheckout && payLaterShown,
  orderAmountCents: openOrderAmountCents,
  orderLaterAmountCents: openOrderLaterAmountCents,
 });
 // The option as the candidate last chose it (updated on the click, not on the next render): a registration that
 // was prepared ahead acts on the screen only if this is the second option when its answer arrives.
 const assistedPayOptionRef = useRef<AssistedApplicationPaymentOption>('now');
 const cardSetupLookaheadRef = useRef(createCardSetupLookahead());
 // The candidate has sent the payment: a late "incompatible" fit verdict no longer interrupts it.
 const assistedPaymentStartedRef = useRef(false);
 // Offer open -> checkout start -> payment widget ready, for `assisted_application_checkout_ready`.
 const assistedOfferOpenedAtRef = useRef<{ jobId: string; at: number } | null>(null);
 const assistedCheckoutTimingRef = useRef<{ requestVersion: number; startedAt: number; functionMs: number | null } | null>(null);
 const assistedReadyReportedRef = useRef<Set<string>>(new Set());
 const assistedFitRequestedRef = useRef<string | null>(null);
 const invalidateAssistedCheckout = useCallback(() => {
  if (sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatusRef.current !== 'idle') {
   // Closing the UI is allowed, but forgetting an uncertain payment is not.
   setSumUpPaymentDismissed(true);
   setSumUpPaymentBusy(false);
   return false;
  }
  clearSumUpPaymentResponseTimeout();
  assistedCheckoutRequestVersionRef.current += 1;
  sumUpPaymentRecoveryRequestRef.current += 1;
  assistedCheckoutInFlightRef.current = false;
  assistedPaymentStartedRef.current = false;
  checkoutNavigationStartedRef.current = false;
  // Whatever closes or replaces an offer also drops the sign-in it was waiting for.
  clearAssistedCheckoutAuthResume();
  assistedResumeJobRef.current = null;
  assistedResumeOptionRef.current = null;
  setAssistedCheckoutBusy(false);
  setAssistedCheckoutError(null);
  setSumUpPayment(null);
  setSumUpPaymentExpiredCheckoutId(null);
  setCardSetupExpiredCheckoutId(null);
  setSumUpPaymentDismissed(false);
  sumUpPaymentSubmissionLockRef.current = false;
  updateSumUpPaymentRecoveryStatus('idle');
  advanceSumUpPaymentWidgetResetKey();

  setAssistedCheckoutRedirect(null);
  setSumUpPaymentBusy(false);
  setAssistedPayOption('now');
  assistedPayOptionRef.current = 'now';
  setCardSetup(null);
  setCardSetupFailed(false);
  setPayLaterBlock(null);
  cardSetupLookaheadRef.current.reset();
  return true;
 }, [advanceSumUpPaymentWidgetResetKey, clearSumUpPaymentResponseTimeout, updateSumUpPaymentRecoveryStatus]);
 const [jobDetailPromptCategory, setJobDetailPromptCategory] = useState<string | null>(null);
 useEffect(() => {
 // The employer-hub CTA renders above the gate's description only once its
 // count map has loaded; fetched from the detail render it landed ~1.5s after
 // the gate and shifted it (CLS). Start it at mount on slug routes instead.
 if (initialJobSlug) void fetchEmployerHubCounts();
 // eslint-disable-next-line react-hooks/exhaustive-deps
 }, []);
 // Bridge-page guard (see readBridgeTargetSlug): on a job bridge page the URL
 // segment is the job's OLD slug, not a search keyword. 13 historic slugs start
 // with ricerca-/search-/suche-/recherche- (measured on prod 2026-08-07) and
 // would otherwise seed the search box, filtering the listing on a job URL.
 const isSeededExpiredDetail = Boolean(
  initialJobSlug && onSeededDocument() && seededJobMatchesSlug(initialJobSlug),
 );
 const [searchQuery, setSearchQuery] = useState(() => (readBridgeTargetSlug() || isSeededExpiredDetail ? null : parseJobRouteSearchFilter(initialJobSlug, jobs)) || readSearchQueryFromUrl());
 const deferredSearchQuery = useDeferredValue(searchQuery);
 // Search input is uncontrolled (defaultValue, no `value` prop): keystrokes paint
 // natively in the DOM with zero React involvement, so typing never waits on this
 // ~8500-line monolith's render (profiled at 400-500ms/keystroke under throttled
 // CPU — one giant Fiber, no child boundary to interrupt mid-render). `searchQuery`
 // itself only updates 200ms after typing pauses, driving the (already-deferred)
 // filtering and secondary chrome (clear button, chip highlight). Non-typing
 // writers (chips, clear button, autocomplete, URL sync) go through
 // `applySearchQuery` so a stale pending debounce can't clobber their change; the
 // sync effect below reflects any of these back into the input's DOM value.
 // Latest query requested by a non-typing writer, ahead of the transition
 // commit: a second tap on a search chip while the first transition is still
 // pending must toggle against what the user asked for, not the stale state.
 const latestSearchQueryRef = useRef(searchQuery);
 useEffect(() => {
 latestSearchQueryRef.current = searchQuery;
 }, [searchQuery]);
 const applySearchQuery = useCallback((value: React.SetStateAction<string>) => {
 if (searchDebounceTimerRef.current) {
 clearTimeout(searchDebounceTimerRef.current);
 searchDebounceTimerRef.current = null;
 }
 if (typeof value === 'string') latestSearchQueryRef.current = value;
 startTransition(() => setSearchQuery(value));
 }, []);
 useEffect(() => {
 return () => {
 if (searchDebounceTimerRef.current) clearTimeout(searchDebounceTimerRef.current);
 };
 }, []);
 useEffect(() => {
 if (searchInputRef.current && searchInputRef.current.value !== searchQuery) {
 searchInputRef.current.value = searchQuery;
 }
 }, [searchQuery]);
 // Post-auth prompt trigger effect: see definition below, after
 // `bestRelatedSearchKeyword` is in scope (needs selectedJob + sortedJobs +
 // indexedQueryMatch, all declared further down).
 const [selectedCategory, setSelectedCategory] = useState<JobCategory | 'all'>('all');
 const [selectedContract, setSelectedContract] = useState<ContractType | 'all'>('all');
 const [selectedCompany, setSelectedCompany] = useState<string>('all');
 const [selectedDateRange, setSelectedDateRange] = useState<DateRange>(() => readJobListUrlState().dateRange);
 const [selectedLocation, setSelectedLocation] = useState<string>(() => readJobListUrlState().location);
 const [sortMode, setSortMode] = useState<JobListSort>(() => readJobListUrlState().sort);
 const [selectedSector, setSelectedSector] = useState<string>('all');
 const [showNewOnly, setShowNewOnly] = useState(false);
 // INP: defer the filter atoms that feed the heavy job-filtering memos, exactly
 // as `deferredSearchQuery` defers the search box. A filter chip/dropdown click
 // updates the urgent atom (so the control's active highlight + the active-count
 // badge repaint instantly) while the expensive re-filter+re-render of the whole
 // jobs corpus runs in a non-blocking transition. Without this, every filter
 // click synchronously re-ran all five filter tiers before the next paint —
 // field p75 INP on the job board was 336ms (mobile 416ms). The deferred values
 // converge to the urgent ones within a frame, so the rendered output is byte-
 // identical; only the paint is unblocked. Feed these ONLY into the filter memos
 // below (via passingNonSearchFilters + the cutoff), never into UI-state reads.
 const deferredSelectedCategory = useDeferredValue(selectedCategory);
 const deferredSelectedContract = useDeferredValue(selectedContract);
 const deferredSelectedCompany = useDeferredValue(selectedCompany);
 const deferredSelectedDateRange = useDeferredValue(selectedDateRange);
 const deferredSelectedLocation = useDeferredValue(selectedLocation);
 const deferredSelectedSector = useDeferredValue(selectedSector);
 const deferredShowNewOnly = useDeferredValue(showNewOnly);
 const [showSinceLastVisitOnly, setShowSinceLastVisitOnly] = useState(false);
 const deferredShowSinceLastVisitOnly = useDeferredValue(showSinceLastVisitOnly);
 // ── Saved jobs (#4466) + alert nudge (#4467) ──
 // localStorage-first list; loaded in a post-mount effect (same INP pattern
 // as behaviorData below) and kept in sync across surfaces via the
 // SAVED_JOBS_CHANGED_EVENT window event dispatched by the service.
 const [savedJobs, setSavedJobs] = useState<SavedJobEntry[]>([]);
 const [showSavedOnly, setShowSavedOnly] = useState(false);
 const deferredShowSavedOnly = useDeferredValue(showSavedOnly);
 // Account-gating follow-up: saving now requires a real Firebase login (no
 // anonymous/email-capture fallback). services/jobSaveGate.ts owns the prompt
 // (JobSaveMount renders it on every page); the board only reads whether it is up.
 const saveAuthPromptOpen = useSyncExternalStore(subscribeSavePrompt, isSavePromptOpen, () => false);
 const [jobBoardAlertAuthPromptOpen, setJobBoardAlertAuthPromptOpen] = useState(false);
 const [jobBoardAlertAuthHandoff, setJobBoardAlertAuthHandoff] = useState<JobBoardFilterAlertHandoff | null>(null);
 useEffect(() => {
  if (!authUser?.uid) return;
  releaseSlot('job-board-alert-auth-prompt');
  setJobBoardAlertAuthPromptOpen(false);
  setJobBoardAlertAuthHandoff(null);
 }, [authUser?.uid]);
 const [savedNudge, setSavedNudge] = useState<{ categoryLabel: string; cantonCode: string | null; savedCount: number; category: string } | null>(null);
 // Once per SPA session: never re-arm the nudge after any show/dismiss cycle.
 const savedNudgeArmedRef = useRef(false);
 const [filtersExpanded, setFiltersExpanded] = useState(false);
 const searchInputRef = useRef<HTMLInputElement>(null);
 const searchDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
 // null until Remote Config answers; the button's box is held invisible
 // meanwhile (CLS: +56px under the gate otherwise). See the hook.
 const linkedInAvailable = useLinkedInSignInAvailable();
 const modalGoogleButtonRef = useRef<HTMLDivElement | null>(null);
 const inlineGoogleButtonRef = useRef<HTMLDivElement | null>(null);
 const authUnlockCandidateRef = useRef<string | null>(null);
 const jobAuthExposureRef = useRef<string | null>(null);
 const wasLoggedInRef = useRef(isLoggedIn);

 // ── Personalization: behavior data + derived state ──
 const [behaviorData, setBehaviorData] = useState<BehaviorData | null>(null);
 const [lastVisitTimestamp, setLastVisitTimestamp] = useState<number | null>(null);
 const [savedJobBoardSearchResume, setSavedJobBoardSearchResume] = useState<JobBoardSearchResume | null>(null);
 const [jobBoardSearchResumeLoaded, setJobBoardSearchResumeLoaded] = useState(false);
 const pendingJobBoardSearchResumeRef = useRef<JobBoardSearchResume | null>(null);
 const suppressedJobBoardSearchResumeWriteRef = useRef<JobBoardSearchResume | null>(null);
 const jobBoardSearchResumeInteractionRef = useRef(false);
 const applicationIntentExposureRef = useRef(false);
 const applicationIntentSyncRef = useRef<{ jobId: string; promise: Promise<boolean> } | null>(null);
 const [newJobsDismissed, setNewJobsDismissed] = useState(false);
 const jobNewnessCache = useMemo(() => new WeakMap<JobListing, boolean>(), [enablePersonalization, jobs, lastVisitTimestamp]);
 const isNewSincePreviousVisit = useCallback((job: JobListing): boolean => {
  const cached = jobNewnessCache.get(job);
  if (cached !== undefined) return cached;
  const isNew = enablePersonalization && isJobBoardNewSinceVisit(job, lastVisitTimestamp);
  jobNewnessCache.set(job, isNew);
  return isNew;
 }, [enablePersonalization, jobNewnessCache, lastVisitTimestamp]);
 const [jobMatchProfile, setJobMatchProfile] = useState<JobMatchProfileData | null>(null);
 // INP: behaviorData/jobMatchProfile land via a post-mount effect (localStorage
 // read), not a user interaction — but every memo below that consumes them
 // re-scores the full loaded job list (up to ~12k on the Switzerland-wide
 // aggregator) via computePersonalScore. If that recompute lands while the
 // user taps a job card or filter, the click's own processing queues behind
 // it, inflating that unrelated interaction's INP (field p75 2064ms on
 // /cerca-lavoro-svizzera/, #4302). Deferring these enhancement-only inputs
 // lets React schedule the rescoring at low priority so it yields to a
 // concurrent click instead of blocking it — output is unchanged, only the
 // scheduling shifts.
 const deferredBehaviorData = useDeferredValue(behaviorData);
 const deferredJobMatchProfile = useDeferredValue(jobMatchProfile);
 const deferredUserProfile = useDeferredValue(userProfile);
 // Job-popularity map, fetched instead of bundled (#5001 — see
 // services/jobPopularityService.ts for the measurement that motivated it).
 // Starts as the frozen empty map: getTrendingByLocation() returns [] for it.
 // The recommendation slot shows already loaded jobs until popularity arrives,
 // preserving its geometry even when this optional request fails.
 const [popularity, setPopularity] = useState<Record<string, number>>(EMPTY_JOB_POPULARITY);
 const trendingSectionRef = useRef<HTMLDivElement | null>(null);
 // Deferred for the same reason as the three values above (#4302): it is an
 // enhancement-only input that lands via a post-mount effect, and its arrival
 // re-runs getTrendingByLocation over the whole loaded list. Deferring lets
 // React yield that recompute to a concurrent tap instead of queueing the tap
 // behind it. Output unchanged, only the scheduling.
 const deferredPopularity = useDeferredValue(popularity);

 const [bilingualCvStatus, setBilingualCvStatus] = useState<'checking' | 'signed_out' | 'ready' | 'unavailable' | 'downloading' | 'failed'>('checking');
 const bilingualCvDownloadRef = useRef(false);

 useEffect(() => {
  if (authLoading) {
   setBilingualCvStatus('checking');
   return;
  }
  if (!authUser?.uid || authUser.isAnonymous === true) {
   setBilingualCvStatus('signed_out');
   return;
  }
  if (isCrawlerVisitor) {
   setBilingualCvStatus('unavailable');
   return;
  }

  let cancelled = false;
  setBilingualCvStatus('checking');
  void import('@/services/profileFirestore').then(({ loadUserCvProfile }) => loadUserCvProfile(authUser.uid))
   .then((record) => {
    if (cancelled) return;
    const profile = record?.profile;
    const hasContent = [
     ...(profile?.experienceSummary || []),
     ...(profile?.skills || []),
     ...(profile?.languages || []),
    ].some((value) => typeof value === 'string' && value.trim().length > 0);
    setBilingualCvStatus(record?.status === 'ready' && Boolean(profile?.fullName?.trim()) && hasContent ? 'ready' : 'unavailable');
   })
   .catch(() => {
    if (!cancelled) setBilingualCvStatus('unavailable');
   });
  return () => { cancelled = true; };
 }, [authLoading, authUser?.isAnonymous, authUser?.uid, isCrawlerVisitor]);

 const downloadBilingualCv = useCallback(async () => {
  if ((bilingualCvStatus !== 'ready' && bilingualCvStatus !== 'failed') || bilingualCvDownloadRef.current || !authUser?.uid || authUser.isAnonymous === true || typeof authUser.getIdToken !== 'function') return;
  bilingualCvDownloadRef.current = true;
  setBilingualCvStatus('downloading');
  try {
   const token = await authUser.getIdToken();
   const response = await fetch(DOWNLOAD_BILINGUAL_CV_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
   });
   if (response.status === 401) {
    setBilingualCvStatus('signed_out');
    return;
   }
   if (response.status === 409) {
    setBilingualCvStatus('unavailable');
    return;
   }
   if (!response.ok || !response.headers.get('content-type')?.includes('application/pdf')) {
    setBilingualCvStatus('failed');
    return;
   }
   const pdfUrl = URL.createObjectURL(await response.blob());
   const link = document.createElement('a');
   link.href = pdfUrl;
   link.download = 'CV-IT-DE.pdf';
   document.body.append(link);
   link.click();
   link.remove();
   window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 1000);
   setBilingualCvStatus('ready');
  } catch {
   setBilingualCvStatus('failed');
  } finally {
   bilingualCvDownloadRef.current = false;
  }
 }, [authUser, bilingualCvStatus]);

 // Popularity only changes the below-fold recommendation order. Require a
 // real interaction with the board as well as proximity to that section, so
 // the map is not fetched for a reader who only needs the first page.
 useEffect(() => {
 if (!enablePersonalization || !jobBoardInteractionObserved) return;
 // Another locale's slugs: never rank with them.
 setPopularity(EMPTY_JOB_POPULARITY);
 let cancelled = false;
 let observer: IntersectionObserver | null = null;
 let idleHandle: number | null = null;
 let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
 const start = (): void => {
 loadJobPopularity(locale)
 .then((data) => {
 if (cancelled) return;
 // Keep the frozen empty map on a miss so memo deps stay stable.
 if (Object.keys(data).length > 0) setPopularity(data);
 })
 .catch(() => { /* loadJobPopularity never rejects; belt-and-braces */ });
 };
 const w = window as unknown as {
 requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
 cancelIdleCallback?: (handle: number) => void;
 };
 const scheduleAtIdle = async (): Promise<void> => {
  await waitForInitialPaintOpportunity({ waitForLargestContentfulPaint: true });
  if (cancelled) return;
  if (typeof w.requestIdleCallback === 'function') {
   idleHandle = w.requestIdleCallback(start, { timeout: 8000 });
  } else {
   fallbackTimer = setTimeout(start, 2000);
  }
 };
 const target = trendingSectionRef.current;
 if (target && typeof IntersectionObserver !== 'undefined') {
  observer = new IntersectionObserver((entries) => {
   if (!entries.some((entry) => entry.isIntersecting)) return;
   observer?.disconnect();
   observer = null;
   void scheduleAtIdle();
  }, { rootMargin: '400px 0px' });
  observer.observe(target);
 } else {
  void scheduleAtIdle();
 }
 return () => {
  cancelled = true;
  observer?.disconnect();
  if (idleHandle !== null) w.cancelIdleCallback?.(idleHandle);
  if (fallbackTimer !== null) clearTimeout(fallbackTimer);
 };
 }, [enablePersonalization, jobBoardInteractionObserved, locale]);

 // Keep one previous-visit boundary stable across board remounts in this tab.
 // The snapshot expires 30 minutes after the last board mount. The existing
 // behavior tracker remains responsible for consent and for marking visits.
 useEffect(() => {
 if (!enablePersonalization && !enableApplicationIntentRanking) return;
 if (!enablePersonalization) {
  setBehaviorData(getBehaviorData());
 return;
 }
 const result = readOrCaptureJobBoardReturnVisitSnapshot({
  store: jobBoardReturnVisitSnapshotStore,
  storage: getJobBoardReturnVisitStorage(),
  now: Date.now(),
  startVisit: readBehaviorAndMarkVisit,
 });
 setBehaviorData(result.visit?.data ?? getBehaviorData());
 setLastVisitTimestamp(result.snapshot.previousLastVisit);
 }, [enablePersonalization, enableApplicationIntentRanking, behaviorHydrationRevision]);

 // Search resume is a local convenience, independent of ranking or alert
 // experiments. Read it after mount so blocked storage never affects render.
 useEffect(() => {
  setSavedJobBoardSearchResume(readJobBoardSearchResume(getJobBoardSearchResumeStorage()));
  setJobBoardSearchResumeLoaded(true);
 }, []);

 // Preference changes happen in the profile surface, which can remain mounted
 // beside the board during an SPA session. Refresh immediately so a signal
 // opt-out also removes the local ranking treatment without a full remount.
 useEffect(() => {
  const onBehaviorDataChanged = () => setBehaviorData(getBehaviorData());
  window.addEventListener(BEHAVIOR_DATA_CHANGED_EVENT, onBehaviorDataChanged);
  return () => window.removeEventListener(BEHAVIOR_DATA_CHANGED_EVENT, onBehaviorDataChanged);
 }, []);

 // Load survey-derived job-match profile (sector/canton/experience level).
 // Independent of behaviorData: a user who only completed SalarySurvey (no
 // browsing history yet) still gets ranked/filtered results.
 useEffect(() => {
 if (!enablePersonalization) return;
 setJobMatchProfile(loadJobMatchProfile());
 }, [enablePersonalization]);

 // Saved jobs (#4466): post-mount localStorage read (INP pattern above) +
 // re-read on every mutation broadcast by services/savedJobsService.ts, so
 // the list card stars, the detail chip and the filter-pill counter stay in
 // sync no matter which surface toggled the save.
 useEffect(() => {
 setSavedJobs(loadSavedJobs());
 const onChanged = () => setSavedJobs(loadSavedJobs());
 window.addEventListener(SAVED_JOBS_CHANGED_EVENT, onChanged);
 return () => window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, onChanged);
 }, []);

 const savedJobIds = useMemo(() => new Set(savedJobs.map((entry) => entry.id)), [savedJobs]);

 const handleToggleSave = useCallback((job: JobListing, surface: SaveJobSurface = 'list') => {
 requestJobSave(toSaveableJob(job), surface, authUser?.uid ?? null);
 }, [authUser?.uid]);

 const handleToggleSaveFromList = useCallback(
 (job: JobListing) => handleToggleSave(job, 'list'),
 [handleToggleSave],
 );

 // The saved-only pill stashes "turn the filter on" through the shared prompt;
 // a pending bookmark is replayed by services/jobSaveGate.ts, on every page.
 useEffect(() => {
 if (!authUser?.uid) return;
 if (consumePendingSavedFilter()) setShowSavedOnly(true);
 }, [authUser?.uid]);

 // Track filter usage changes
 useEffect(() => {
 if (!enablePersonalization) return;
 if (selectedCategory !== 'all') trackFilterUsage('category', selectedCategory);
 }, [enablePersonalization, selectedCategory]);
 useEffect(() => {
 if (!enablePersonalization) return;
 if (selectedLocation !== 'all') trackFilterUsage('location', selectedLocation);
 }, [enablePersonalization, selectedLocation]);
 useEffect(() => {
 if (!enablePersonalization) return;
 if (selectedContract !== 'all') trackFilterUsage('contract', selectedContract);
 }, [enablePersonalization, selectedContract]);

 // Track search queries (debounced via deferredSearchQuery)
 useEffect(() => {
 if (!enablePersonalization || !deferredSearchQuery.trim()) return;
 trackSearchBehavior(deferredSearchQuery.trim(), 0);
 setBehaviorData(getBehaviorData());
 }, [enablePersonalization, deferredSearchQuery]);

 // Trending jobs for user's location
 const userLocation = userProfile?.municipality ?? null;
 const trendingJobs = useMemo(() => {
 if (!enablePersonalization) return [];
 return getTrendingByLocation(jobs, deferredPopularity, userLocation);
 }, [enablePersonalization, jobs, deferredPopularity, userLocation]);

 // Count of jobs whose personal score is boosted by any signal (behavior,
 // tax/onboarding profile, or job-match survey profile). Feeds both the
 // "Personalizzato per te" pill and the job_match_impression analytics event.
 //
 // Scored ONCE per input change and shared with sortedJobs below (#9583):
 // both used to score the full list separately, with the user-side inputs
 // recompiled for every job — a returning user at the tracker caps froze the
 // main thread for 14 s (1x CPU) right after mount and again on every
 // deferred search keystroke (trackSearch refreshes behaviorData).
 const [scheduledPersonalScores, setScheduledPersonalScores] = useState<{
 scores: Map<JobListing, PersonalScore>;
 /** The list these scores were computed on. */
 jobs: typeof jobs;
 personalization: boolean;
 applicationIntent: boolean;
 } | null>(null);
 const personalScoreByJob = (enablePersonalization || enableApplicationIntentRanking) && deferredBehaviorData
 && scheduledPersonalScores?.personalization === enablePersonalization
 && scheduledPersonalScores?.applicationIntent === enableApplicationIntentRanking
 ? scheduledPersonalScores.scores
 : null;
 useEffect(() => {
 if ((!enablePersonalization && !enableApplicationIntentRanking) || !deferredBehaviorData) return;
 // A new query cancels unfinished scoring; sorting only sees complete maps.
 return schedulePersonalJobScores(jobs, createPersonalScorer(
  deferredBehaviorData,
  deferredUserProfile ?? null,
  deferredJobMatchProfile,
  {
   applicationIntentRankingEnabled: enableApplicationIntentRanking,
   personalizationEnabled: enablePersonalization,
  },
 ), scores => startTransition(() => setScheduledPersonalScores({
  scores, jobs, personalization: enablePersonalization, applicationIntent: enableApplicationIntentRanking,
 })));
 }, [enablePersonalization, enableApplicationIntentRanking, deferredBehaviorData, jobs, deferredUserProfile, deferredJobMatchProfile]);
 const matchedJobCount = useMemo(() => {
 if (!personalScoreByJob) return 0;
 let count = 0;
 for (const personal of personalScoreByJob.values()) if (personal.score > 0) count++;
 return count;
 }, [personalScoreByJob]);

 // Whether personalization is actively changing sort order (any job scored > 0)
 const isPersonalizationActive = matchedJobCount > 0;

 // Low-cardinality experiment exposure; this helper is Firebase Analytics-only
 // and deliberately carries no user, employer, or job identifiers.
 useEffect(() => {
 if ((!enablePersonalization && !enableApplicationIntentRanking) || !behaviorData || applicationIntentExposureRef.current) return;
 applicationIntentExposureRef.current = true;
 Analytics.trackExperimentEvent('application_intent_ranking_exposure', {
  experiment_id: 'application_intent_ranking',
  variant: enableApplicationIntentRanking ? 'treatment' : 'control',
 });
 }, [enablePersonalization, enableApplicationIntentRanking, behaviorData]);

 // Analytics: track personalization state
 // Matches counted on the first page alone, while the catalogue is held, are not
 // the matches of the board. A cold start does not depend on it.
 // The catalogue lands one render before its scores: until then the count is
 // still the first page's.
 const matchesAwaitCatalog = catalogHeld && (fullLoadPending || scheduledPersonalScores?.jobs !== jobs);
 useEffect(() => {
 if (!enablePersonalization || !behaviorData || !isPersonalizationActive || matchesAwaitCatalog) return;
 Analytics.trackSelectContent('personalization_active', 'job_board');
 Analytics.trackJobMatchImpression(matchedJobCount);
 // Counted once on the catalogue: from here a new list is an ordinary one.
 if (catalogHeld) setCatalogHeld(false);
 }, [enablePersonalization, isPersonalizationActive, behaviorData, matchedJobCount, matchesAwaitCatalog]);
 useEffect(() => {
 if (!enablePersonalization || !behaviorData || isPersonalizationActive) return;
 if (behaviorData.viewedJobs.length === 0 && behaviorData.searches.length === 0) {
 Analytics.trackSelectContent('personalization_cold_start', 'job_board');
 }
 }, [enablePersonalization, isPersonalizationActive, behaviorData, matchedJobCount]);

 // Apply filter params from SiteSearch navigation (location, search query)
 useEffect(() => {
 if (!initialFilterParams) return;
  if (initialFilterParams.location || initialFilterParams.query) {
   jobBoardSearchResumeInteractionRef.current = true;
  }
 if (initialFilterParams.location) {
 setSelectedLocation(initialFilterParams.location);
 }
 if (initialFilterParams.query) {
 applySearchQuery(initialFilterParams.query);
 }
 // Signal to parent that params have been consumed so they aren't re-applied
 onFilterParamsConsumed?.();
 }, [initialFilterParams, onFilterParamsConsumed]);

 // Device breakpoints for conditional ad rendering (prevents CSS-hidden width=0 bug)
 const isMobile = useMediaQuery('(max-width: 767px)'); // md breakpoint
 const isDesktopLg = useMediaQuery('(min-width: 1024px)'); // lg breakpoint
 const isDesktopXl = useMediaQuery('(min-width: 1280px)'); // xl breakpoint

 const jobLinkRef = useNavExperiment();

 // --- List state preservation across detail navigation ---
 const savedListState = useRef<{ page: number; scrollY: number; query: string } | null>(null);
 const skipPageReset = useRef(false);
 const prevSlugRef = useRef(initialJobSlug);
 // A job opened with a real page load leaves the list's state behind: read what
 // this document got back (services/jobPageNavigation.ts).
 const [listReturnAtMount] = useState(() => jobListReturnForDocument());
 const pendingListReturnRef = useRef<JobListReturn | null>(listReturnAtMount?.kind === 'list' ? listReturnAtMount.state : null);
 const detailListReturnRef = useRef<JobListReturn | null>(listReturnAtMount?.kind === 'job' ? listReturnAtMount.state : null);
 const listViewRef = useRef<JobListView | null>(detailListReturnRef.current);
 const detailOpenAttemptRef = useRef(0);

 // Restore page + scroll when returning from job detail to list
 useEffect(() => {
 const shouldRestore = shouldRestoreJobBoardListState(prevSlugRef.current, initialJobSlug, jobs);
 prevSlugRef.current = initialJobSlug;
 if (shouldRestore && detailListReturnRef.current) {
 // Back to a list this document never showed: the effect below puts it back.
 pendingListReturnRef.current = detailListReturnRef.current;
 detailListReturnRef.current = null;
 savedListState.current = null;
 } else if (shouldRestore && savedListState.current) {
 const { page: savedPage, scrollY, query } = savedListState.current;
 skipPageReset.current = true;
 setPage(savedPage);
 applySearchQuery(query);
 syncQueryParamsToUrl({ q: query || null });
 savedListState.current = null;
 requestAnimationFrame(() => window.scrollTo({ top: scrollY, behavior: 'instant' }));
 }
 }, [initialJobSlug, jobs]);

 // ⌘K / Ctrl+K keyboard shortcut to focus search
 useEffect(() => {
 const handler = (e: KeyboardEvent) => {
 if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
 e.preventDefault();
 searchInputRef.current?.focus();
 }
 };
 window.addEventListener('keydown', handler);
 return () => window.removeEventListener('keydown', handler);
 }, []);

 const activeFilterCount = useMemo(() => {
 let count = 0;
 if (searchQuery.trim()) count++;
 if (selectedCategory !== 'all') count++;
 if (selectedContract !== 'all') count++;
 if (selectedCompany !== 'all') count++;
 if (selectedDateRange !== 'all') count++;
 if (selectedLocation !== 'all') count++;
 if (selectedSector !== 'all') count++;
 if (showNewOnly) count++;
 if (showSinceLastVisitOnly) count++;
 if (showSavedOnly) count++;
 return count;
 }, [searchQuery, selectedCategory, selectedContract, selectedCompany, selectedDateRange, selectedLocation, selectedSector, showNewOnly, showSinceLastVisitOnly, showSavedOnly]);

 const resetAllFilters = useCallback(() => {
 jobBoardSearchResumeInteractionRef.current = true;
 applySearchQuery('');
 setSelectedCategory('all');
 setSelectedContract('all');
 setSelectedCompany('all');
 setSelectedDateRange('all');
 setSelectedLocation('all');
 setSelectedSector('all');
 setShowNewOnly(false);
 setShowSinceLastVisitOnly(false);
 setShowSavedOnly(false);
 }, []);
 const [page, setPage] = useState(() => readPageFromUrl());
 // Salary-range filter from the calculator's reverse bridge (issue #4307).
 const [salaryRangeFilter, setSalaryRangeFilter] = useState(() => readSalaryRangeFromUrl());
 const clearSalaryRangeFilter = useCallback(() => {
 setSalaryRangeFilter({ min: null, max: null });
 syncQueryParamsToUrl({ salarioMin: null, salarioMax: null });
 }, []);
 // Counter incremented on page/search changes to force ad slot remount
 const [adRefreshKey, setAdRefreshKey] = useState(0);
 const currentJobBoardResumeRouteSlug = useMemo(() => {
  if (!initialJobSlug || isSeededExpiredDetail || readBridgeTargetSlug()) return null;
  return parseLocationSlugFilter(initialJobSlug) ? initialJobSlug : null;
 }, [initialJobSlug, isSeededExpiredDetail, seedPathname]);
 const currentJobBoardCanton = initialFilterCanton || getDefaultCantonForVisit();
 const currentJobBoardSearchResume = useMemo(() => buildJobBoardSearchResume({
  keyword: searchQuery,
  canton: currentJobBoardCanton,
  category: selectedCategory,
  contract: selectedContract,
  company: selectedCompany,
  dateRange: selectedDateRange,
  location: selectedLocation,
  sector: selectedSector,
  routeSlug: currentJobBoardResumeRouteSlug,
 }), [
  currentJobBoardCanton,
  currentJobBoardResumeRouteSlug,
  initialJobSlug,
  searchQuery,
  selectedCategory,
  selectedContract,
  selectedCompany,
  selectedDateRange,
  selectedLocation,
  selectedSector,
 ]);

 const applyJobBoardSearchResume = useCallback((search: JobBoardSearchResume) => {
  applySearchQuery(search.keyword);
  setSelectedCategory(search.category as JobCategory | 'all');
  setSelectedContract(search.contract as ContractType | 'all');
  setSelectedCompany(search.company);
  setSelectedDateRange(search.dateRange as DateRange);
  setSelectedLocation(search.location);
  setSelectedSector(search.sector);
  // Relative/temporary filters and the calculator bridge are not part of the
  // saved search, so clear them instead of silently combining old criteria.
  setShowNewOnly(false);
  setShowSinceLastVisitOnly(false);
  setShowSavedOnly(false);
  setPage(1);
  setMobileJobLimit(10);
  clearSalaryRangeFilter();
  syncQueryParamsToUrl({
   q: search.keyword || null,
   page: null,
   alert: null,
  });
 }, [applySearchQuery, clearSalaryRangeFilter]);

 // Apply a cross-canton resume only after the existing route callback has
 // switched the board scope. Keeping the pending copy until the rendered
 // controls match prevents a transient save of the old filters under the new
 // canton.
 useEffect(() => {
  const pending = pendingJobBoardSearchResumeRef.current;
  if (!pending) return;
  if (currentJobBoardCanton !== pending.canton || (initialJobSlug || null) !== pending.routeSlug) return;
  if (!areJobBoardSearchResumesEqual(currentJobBoardSearchResume, pending)) {
   applyJobBoardSearchResume(pending);
   return;
  }
  pendingJobBoardSearchResumeRef.current = null;
  suppressedJobBoardSearchResumeWriteRef.current = null;
 }, [
  applyJobBoardSearchResume,
  currentJobBoardCanton,
  currentJobBoardSearchResume,
  initialJobSlug,
 ]);

 useEffect(() => {
  if (!jobBoardSearchResumeLoaded || !hasUsefulJobBoardSearchResume(currentJobBoardSearchResume)) return;
  if (pendingJobBoardSearchResumeRef.current) return;
  if (!jobBoardSearchResumeInteractionRef.current) return;

  const suppressed = suppressedJobBoardSearchResumeWriteRef.current;
  if (suppressed) {
   if (areJobBoardSearchResumesEqual(currentJobBoardSearchResume, suppressed)) {
    suppressedJobBoardSearchResumeWriteRef.current = null;
    return;
   }
   suppressedJobBoardSearchResumeWriteRef.current = null;
  }

  const next = { ...currentJobBoardSearchResume, savedAt: Date.now() };
  writeJobBoardSearchResume(next, getJobBoardSearchResumeStorage());
  setSavedJobBoardSearchResume(next);
 }, [jobBoardSearchResumeLoaded, currentJobBoardSearchResume]);

 const handleResumeJobBoardSearch = useCallback(() => {
  const saved = savedJobBoardSearchResume;
  if (!hasUsefulJobBoardSearchResume(saved)) return;

  pendingJobBoardSearchResumeRef.current = saved;
  suppressedJobBoardSearchResumeWriteRef.current = saved;
  const needsRouteChange = currentJobBoardCanton !== saved.canton || (initialJobSlug || null) !== saved.routeSlug;
  if (needsRouteChange) {
   if (!onJobRouteChange) {
    pendingJobBoardSearchResumeRef.current = null;
    suppressedJobBoardSearchResumeWriteRef.current = null;
    return;
   }
   onJobRouteChange(saved.routeSlug || undefined, saved.canton);
   return;
  }
  applyJobBoardSearchResume(saved);
 }, [
  applyJobBoardSearchResume,
  currentJobBoardCanton,
  initialJobSlug,
  onJobRouteChange,
  savedJobBoardSearchResume,
 ]);

 const handleClearJobBoardSearchResume = useCallback(() => {
  pendingJobBoardSearchResumeRef.current = null;
  suppressedJobBoardSearchResumeWriteRef.current = hasUsefulJobBoardSearchResume(currentJobBoardSearchResume)
   ? currentJobBoardSearchResume
   : null;
  clearJobBoardSearchResume(getJobBoardSearchResumeStorage());
  setSavedJobBoardSearchResume(null);
 }, [currentJobBoardSearchResume]);

 const resumeJobBoardSearch = jobBoardSearchResumeLoaded
  && shouldOfferJobBoardSearchResume({
   saved: savedJobBoardSearchResume,
   current: currentJobBoardSearchResume,
   currentCanton: currentJobBoardCanton,
   currentRouteSlug: currentJobBoardResumeRouteSlug,
   canChangeRoute: Boolean(onJobRouteChange),
  })
  ? savedJobBoardSearchResume
  : null;

 const [authGateOpen, setAuthGateOpen] = useState(false);
 const [pendingJob, setPendingJob] = useState<JobListing | null>(null);
 const [authBusy, setAuthBusy] = useState<'google' | 'facebook' | 'email' | 'linkedin' | null>(null);
 const [authError, setAuthError] = useState<string | null>(null);
 const [authNotice, setAuthNotice] = useState<{ kind: 'pending'; email: string } | null>(null);
 const [modalGoogleButtonReady, setModalGoogleButtonReady] = useState(false);
 const [inlineGoogleButtonReady, setInlineGoogleButtonReady] = useState(false);
 const [emailInput, setEmailInput] = useState('');
 const [showSwissBubbleMap, setShowSwissBubbleMap] = useState(false);
 const mapMode = currentJobBoardCanton === JOB_BOARD_CANTON_AGGREGATE ? 'national' : 'canton';
 const mapCantonCodes = useMemo(() => {
  if (mapMode === 'national') return [...CANTON_CODES];
  const scoped = expandCantonGroup(currentJobBoardCanton).filter((code) => CANTON_CODES.includes(code));
  return scoped.length > 0 ? scoped : ['TI'];
 }, [currentJobBoardCanton, mapMode]);
 const swissCantonMapData: CantonJobsData[] = useMemo(() => {
  const counts = new Map<string, number>(CANTON_CODES.map((code) => [code, 0]));
  for (const job of jobs) {
   const code = String(job.canton || '').toUpperCase();
   if (counts.has(code)) counts.set(code, (counts.get(code) || 0) + 1);
  }
  return CANTON_CODES.map((code) => ({
   cantonCode: code,
   name: getCantonLabel(code, locale),
   count: counts.get(code) || 0,
   href: buildPath({ activeTab: 'job-board', jobBoardCanton: code }, locale),
  }));
 }, [jobs, locale]);
 const swissCityMapData: CityJobsData[] = useMemo(() => {
  if (!showSwissBubbleMap || mapMode !== 'canton') return [];
  const scope = new Set(mapCantonCodes);
  const groups = new Map<string, { cantonCode: string; name: string; count: number }>();
  for (const job of jobs) {
   const cantonCode = String(job.canton || '').toUpperCase();
   const name = String(job.addressLocality || '').trim();
   if (!scope.has(cantonCode) || !name) continue;
   const key = `${cantonCode}|${normalizeLocalityKey(name)}`;
   const group = groups.get(key);
   if (group) group.count += 1;
   else groups.set(key, { cantonCode, name, count: 1 });
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale));
 }, [jobs, locale, mapCantonCodes, mapMode, showSwissBubbleMap]);
 const totalJobsByCanton = useMemo(
  () => Object.fromEntries(swissCantonMapData.map(({ cantonCode, count }) => [cantonCode, count])),
  [swissCantonMapData],
 );
 const swissMapCopy: SwissBubbleMapCopy = useMemo(() => ({
  allCantonsHeading: t('jobBoard.map.allCantons'),
  cantonHeading: (canton) => t('jobBoard.map.cantonHeading', { canton }),
  cantonsHeading: t('jobBoard.map.cantonsHeading'),
  municipalitiesHeading: t('jobBoard.map.municipalitiesHeading'),
  municipalityCount: (count) => t('jobBoard.map.municipalityCount', { count }),
  municipalLogoNote: t('jobBoard.map.municipalLogoNote'),
  offerCount: (count) => t(count === 1 ? 'jobBoard.map.oneOffer' : 'jobBoard.map.manyOffers', { count }),
  viewJobs: t('jobBoard.map.viewJobs'),
  noMunicipalities: t('jobBoard.map.noMunicipalities'),
  unmappedOffers: (count) => t('jobBoard.map.unmappedOffers', { count }),
  closeDetails: (name) => t('jobBoard.map.closeDetails', { name }),
  mapAriaLabel: t('jobBoard.map.mapAriaLabel'),
  cantonMapAriaLabel: (canton) => t('jobBoard.map.cantonMapAriaLabel', { canton }),
  mapInteractionHint: (mode) => t(mode === 'national' ? 'jobBoard.map.nationalInteractionHint' : 'jobBoard.map.cantonInteractionHint'),
  cantonsListAriaLabel: t('jobBoard.map.cantonsListAriaLabel'),
  municipalitiesListAriaLabel: t('jobBoard.map.municipalitiesListAriaLabel'),
  swisstopoAttribution: t('jobBoard.map.swisstopoAttribution'),
  commonsAttribution: t('jobBoard.map.commonsAttribution'),
  symbolSource: t('jobBoard.map.symbolSource'),
 }), [t, translationRevision]);
 const buildSwissCityMapHref = useCallback((cantonCode: string, cityName: string) => (
  buildSwissCityMapRoute(cantonCode, cityName, locale)
 ), [locale]);
 useEffect(() => setShowSwissBubbleMap(false), [currentJobBoardCanton]);

 const [emailAccessGranted, setEmailAccessGranted] = useState(
 () => !!readBestEffortLocalStorage(JOB_EMAIL_ACCESS_KEY)
 );
 const authResolved = !authLoading;
 const hasAccess = isLoggedIn || emailAccessGranted || isCrawlerVisitor;
 const linkedinReturnFailed = useLinkedInReturnRecovery({
  linkedInBusy: authBusy === 'linkedin',
  emailBusy: authBusy === 'email',
  authLoading,
  hasAccess,
  clearLinkedInBusy: () => setAuthBusy((current) => (current === 'linkedin' ? null : current)),
 });

 // A save tapped on the GATE, then unlocked by the email-capture form instead
 // of by signing in. `emailAccessGranted` grants access with NO Firebase uid,
 // so the replay in jobSaveGate — correctly gated on uid, since `ensureSavedJob`
 // cannot write without one — never fires, and the intent would sit in
 // localStorage until its 15-minute TTL while the now-unlocked header shows
 // the bookmark as un-saved. The reader tapped save and nothing happened.
 // Re-ask instead of dropping it: the modal is the same one their tap opened,
 // and this is the moment it can actually be satisfied. Once per mount — a
 // ref, not state, so re-asking cannot loop through its own re-render.
 const gateSaveReaskedRef = useRef(false);
 useEffect(() => {
 if (!hasAccess || authUser?.uid || gateSaveReaskedRef.current) return;
 const intent = peekPendingSave();
 if (intent?.kind !== 'save_job' || intent.surface !== 'detail_gate') return;
 gateSaveReaskedRef.current = true;
 openSavePrompt();
 Analytics.trackEvent('save_signin_prompt_shown', { job_id: intent.entry.id, surface: 'detail_gate_unlocked' });
 }, [hasAccess, authUser?.uid]);

 // Bridge detection: the plugin writes window.__BRIDGE_TARGET_SLUG__ in the static HTML for old URLs.
 // Hoisted above the slug-filter memos below: its presence is the authoritative
 // "this URL is a JOB page, not a filter landing" signal, and they need it.
 // Deps on `seedPathname`, NOT `[initialJobSlug]` and NOT `[]`: its guard
 // (readBridgeTargetSlug -> onSeededDocument) compares PATHNAMES, and
 // `initialJobSlug` can stay equal across two different pathnames (a bridge
 // page and a search-cluster page can share a slug — see the previousSlugs
 // alias comment below). A slug-keyed memo would then pin the bridge slug of
 // the page we arrived on across a soft-navigation the guard is meant to
 // catch. Same fix, same reason as `seededJob`/`clusterSeed` above.
 const bridgeTargetSlug = useMemo(() => readBridgeTargetSlug(), [seedPathname]);

 // A bridge page IS a job page. Its URL is a job's OLD slug, and a handful of
 // those old slugs happen to start with a filter-landing prefix — measured on
 // prod 2026-08-07: 8 aliases start with azienda-/company-/unternehmen-/entreprise-
 // and 13 with ricerca-/search-/suche-/recherche-. Parsing them as company /
 // location / search landings sends an INDEXED URL to the wrong page.
 //
 // `parseCompanySlugFilter` used to catch the company ones by scanning
 // `jobs[].previousSlugs`, but the slim index no longer carries that field
 // (build-plugins/shared/slimJobIndex.ts). Search-prefixed job slugs need the
 // same active-job disambiguation: a real title can begin with `ricerca-` even
 // when the URL is not a search landing.
 //
 // The build-injected global is the right signal: synchronous, present at
 // first paint, and set by the very plugin that emits the bridge page.
 const isBridgePage = !!bridgeTargetSlug;

 const companySlugFilter = useMemo(() => {
  if (isBridgePage) return null;
  const filter = parseCompanySlugFilter(initialJobSlug, jobs);
  if (!filter) return null;
  // If the build plugin seeded expired data specifically for this slug, the URL is
  // an expired job page — not a company filter page. This catches expired jobs whose
  // company name starts with "azienda-" etc. The slug-specific match prevents stale
  // window globals from a previous SPA navigation triggering a false positive.
  if (isSeededExpiredDetail) return null;
  return filter;
 }, [initialJobSlug, jobs, isBridgePage, isSeededExpiredDetail]);
 const locationSlugFilter = useMemo(
 () => (isBridgePage || isSeededExpiredDetail ? null : parseLocationSlugFilter(initialJobSlug)),
 [initialJobSlug, isBridgePage, isSeededExpiredDetail],
 );
 const searchSlugFilter = useMemo(
 () => (isBridgePage || isSeededExpiredDetail ? null : parseJobRouteSearchFilter(initialJobSlug, jobs)),
 [initialJobSlug, jobs, isBridgePage, isSeededExpiredDetail],
 );
 // Title-cased search keyword for the search-landing H1 (e.g. "verkaufsberater
 // in tessin" → "Verkaufsberater In Tessin"). Keeps the keyword in the H1 after
 // hydration instead of falling back to the generic job-board title.
 const searchHeadingQuery = useMemo(
 () => (searchSlugFilter ? searchSlugFilter.replace(/(^|\s)(\p{L})/gu, (_m, p, c) => p + c.toUpperCase()) : ''),
 [searchSlugFilter],
 );

 useEffect(() => {
 const syncFromUrl = () => {
 // Same route-slug guard as `searchSlugFilter` above:
 // On a job bridge page the URL segment is a job's old slug, not a search
 // keyword, and an active job whose slug starts with a
 // reserved prefix is not a search landing either.
 const next = (isBridgePage || isSeededExpiredDetail ? null : parseJobRouteSearchFilter(initialJobSlug, jobs)) || readSearchQueryFromUrl();
 const nextPage = readPageFromUrl();
 const restored = readJobListUrlState();
 setSelectedLocation(restored.location);
 setSelectedDateRange(restored.dateRange);
 setSortMode(restored.sort);
 applySearchQuery((prev) => (prev === next ? prev : next));
 setPage(nextPage);
 // Query changes are refreshed exactly once by the deferred-filter effect
 // below. Only a page-only history restore needs the direct bump here; this
 // keeps `syncQueryParamsToUrl`/popstate restores idempotent for in-feed
 // placeholder reservation.
 if (shouldRefreshInfeedAdsOnUrlRestore(searchQuery, next, page, nextPage)) {
   setAdRefreshKey((k) => k + 1);
 }
 };
 window.addEventListener('popstate', syncFromUrl);
 return () => window.removeEventListener('popstate', syncFromUrl);
 }, [initialJobSlug, jobs, isBridgePage, isSeededExpiredDetail, page, searchQuery]);

 useEffect(() => {
 const next = searchSlugFilter || readSearchQueryFromUrl();
 applySearchQuery((prev) => (prev === next ? prev : next));
 }, [searchSlugFilter, initialJobSlug]);

 const commitSearchQuery = useCallback((value: string) => {
 const next = value.trim();
 jobBoardSearchResumeInteractionRef.current = true;
 applySearchQuery(next);
 if (!searchSlugFilter) syncQueryParamsToUrl({ q: next || null }, 'push');
 }, [applySearchQuery, searchSlugFilter]);
 /**
 * Initial-mount data load (D9 + D11 + E4).
 *
 * Canton routes load their locale-specific shard; the national route loads
 * the complete locale slim index from the same build snapshot. A missing
 * canton shard falls back to that index scoped to the requested canton.
 *
 * D11 — referrer-aware default canton:
 *   - referrer contains "frontaliere" → start on TI shard (single fetch).
 *   - otherwise → complete Swiss inventory.
 *
 * Cancellation: the effect aborts state writes when `cancelled` flips to
 * true, so a locale change mid-flight cannot stomp the next load.
 */
 useEffect(() => {
 let cancelled = false;
 let cancelCatalogBackgroundWait: (() => void) | null = null;
 // Fresh load for this locale/canton → the authoritative index is pending again.
 setFullLoadPending(true);
 setCatalogLoadFailed(false);
 setCatalogHeld(false);

 const waitForCatalogBackground = (): Promise<void> => new Promise((resolve) => {
  let settled = false;
  let cancelScheduled: (() => void) | null = null;
  const finish = (): void => {
   if (settled) return;
   settled = true;
   cancelScheduled = null;
   cancelCatalogBackgroundWait = null;
   resolve();
  };
  // Keep the full-catalog parse outside the same bounded initial-LCP window
  // used by bootstrap. This preserves the interaction-independent hydration
  // contract without letting the background work compete with the static
  // snapshot's largest candidate.
  cancelScheduled = scheduleAfterPaintOpportunity(finish, INITIAL_LARGEST_CONTENTFUL_PAINT_TIMEOUT_MS);
  cancelCatalogBackgroundWait = () => {
   cancelScheduled?.();
   finish();
  };
 });
 const waitForCatalogDemand = (): Promise<void> => new Promise((resolve) => {
  setCatalogHeld(true);
  releaseCatalogDemandRef.current = resolve;
  cancelCatalogBackgroundWait = resolve;
 });

 /**
 * First-page slim asset (#2580): the first ~50 records of the slim index,
 * a tiny payload that lets page-1 cards paint immediately instead of waiting
 * on the ~1.9 MB full index + the synchronous normalize of all ~5.5k records.
 * Returns null on any miss (asset CDN-offloaded / 404 / parse error) so the
 * caller falls straight through to the full index — graceful degradation, no
 * hard dependency on the new asset existing.
 */
 const loadFirstPageSlim = async (): Promise<JobListing[] | null> => {
 try {
 const res = await fetch(cdnDataUrl(`/data/${firstPageIndexFileName(locale)}`));
 if (!res.ok) return null;
 const data = await parseJsonResponse(res);
 if (!Array.isArray(data) || data.length === 0) return null;
 return data as JobListing[];
 } catch {
 return null;
 }
 };

 /** Legacy locale-wide fallback (FRO-386): the whole inventory. `fetchAllJobs`
  * retries once by itself (compact catalogue, then slim index). */
 const loadLegacyLocaleJobs = async (): Promise<JobListing[]> =>
 await fetchAllJobs(locale) as unknown as JobListing[];

 const finalize = async (
  raw: ReadonlyArray<JobListing>,
  unscopedRaw?: ReadonlyArray<JobListing>,
  options: { deferCommit?: boolean; clearFullLoadPending?: boolean } = {},
 ): Promise<void> => {
 if (cancelled) return;
 const deduped = await normalizeJobPool(raw);
 if (cancelled) return;
 // Re-apply any per-job detail already fetched (e.g. enriched onto the seeded
 // record before this full-index load landed) so replacing `jobs` doesn't drop it.
 const reEnriched = resolvedJobDetail.size === 0
 ? deduped
 : deduped.map((j) => {
 const d = j.id ? resolvedJobDetail.get(j.id) : undefined;
 return d ? { ...j, ...d } : j;
 });
 // Keep the build-seeded detail job if the loaded shard doesn't contain it
 // (cross-shard / bridge target): otherwise replacing `jobs` would null out
 // `selectedJob` and flash JobOrphanView at the jobsLoading===false boundary.
 let finalJobs: JobListing[] = reEnriched;
 if (seededJob?.id && !reEnriched.some((j) => j.id === seededJob.id)) {
  const d = resolvedJobDetail.get(seededJob.id);
  finalJobs = [d ? { ...seededJob, ...d } : seededJob, ...reEnriched];
 }
 // Capture the unscoped pool for cross-canton fallback when canton-scoped
 // searches return zero. Same normalize+dedupe so cross-canton matches share
 // the JobListing shape downstream consumers expect.
 let normalizedFull: JobListing[] | null = null;
 if (unscopedRaw && unscopedRaw.length > 0) {
 normalizedFull = await normalizeJobPool(unscopedRaw);
  if (cancelled) return;
 }
 if (options.deferCommit) await yieldToMainThread();
 if (cancelled) return;
 const commit = (): void => {
  setJobs(finalJobs);
  registerJobSlugMap(finalJobs);
  if (normalizedFull) setUnscopedJobs(normalizedFull);
  setJobsLoading(false);
  if (options.clearFullLoadPending) setFullLoadPending(false);
 };
 if (options.deferCommit) startTransition(commit);
 else commit();
 };

 const run = async (): Promise<void> => {
 // P7.2 — URL-driven canton pre-filter takes precedence over
 // referrer-based default. /cerca-lavoro-zurigo/ → ZH shard;
 // /cerca-lavoro-svizzera/ → AGGREGATE; legacy /cerca-lavoro-ticino/
 // → TI (router sets jobBoardCanton:'TI' explicitly per P7.1).
 // Hoisted above try/catch so the catch block can scope its legacy
 // fallback to the same canton.
 const targetCanton = initialFilterCanton || getDefaultCantonForVisit();
 let deferAuthoritativeCommit = false;
 let fullLoadCommitQueued = false;
 let catalogFailed = false;

 // Wrap the whole load so `fullLoadPending` clears once the authoritative
 // index settles via ANY exit (full shard, legacy fallback, empty-legacy
 // early-return, or error) — never on the provisional first-page paint below.
 try {
 // First-page fast paint (#2580): on listing routes (no build-time seed),
 // fetch the tiny first-page slim asset first and paint page-1 cards before
 // the full index lands. The authoritative shard continues in a background
 // post-paint window, independent of a board interaction, so the first gesture
 // never starts the full-catalog work. A miss (asset 404 / parse) leaves `jobsLoading` true and takes the
 // existing full-index path immediately. Skipped for canton-scoped pages other than TI because the
 // first-page asset is recency-ordered/TI-dominant — painting it for, say,
 // /cerca-lavoro-zurigo/ would flash mostly-TI cards before the scoped set.
 //
 // Also skipped for any FILTERED view (active search / company / location) or
 // EDITORIAL LANDING (e.g. /cerca-lavoro-ticino/ultimi-3-giorni/, today landing): the
 // slim first-page is a recency-ordered generic payload, so filtering it (or rendering
 // it under an editorial subset) yields a misleading provisional count + fallback
 // banner (e.g. "1 offerta", then "0", then the real "34") before the authoritative
 // shard lands. (editorialLandingDescriptor is declared below via useMemo; this effect
 // closure reads it after render, so it is bound.) Holding the
 // jobsLoading skeleton (hero + skeleton cards, same LCP element) until the full
 // load is cleaner and avoids that flash; the unfiltered listing keeps the paint.
 const firstPaintEligible =
 !seededJob &&
 !searchQuery.trim() && !companySlugFilter && !locationSlugFilter && !editorialLandingDescriptor &&
 (targetCanton === AGGREGATE_CANTON_CODE || targetCanton === 'TI');
 if (firstPaintEligible) {
 const firstPage = await loadFirstPageSlim();
 if (firstPage && !cancelled) {
 await finalize(scopeJobsToCanton(firstPage, targetCanton));
 if (!cancelled) {
  deferAuthoritativeCommit = true;
  if (targetCanton === AGGREGATE_CANTON_CODE && catalogAwaitsReaderRef.current) await waitForCatalogDemand();
  else await waitForCatalogBackground();
 }
 }
 }
 if (cancelled) return;

 try {
 // The aggregate sentinel resolves to the complete locale index in the
 // service; a top-canton sample would disagree with the national SEO count.
 let shardJobs: ReadonlyArray<unknown> = [];
 try {
 shardJobs = await fetchJobsForCanton(targetCanton, locale);
 } catch (err: unknown) {
 // The national inventory has had its one retry inside the service:
 // asking again would only repeat a large download.
 if (targetCanton === AGGREGATE_CANTON_CODE) throw err;
 console.warn('Failed to load jobs from shards:', err);
 reportCaughtError(err, 'jobBoard.loadJobs.shards');
 }

 // Shards not yet deployed (every shard 404'd / empty) or unreadable →
 // legacy loader. The legacy payload is the locale-wide inventory (all 26
 // cantons mixed, TI-dominant). Without a post-filter the canton SERP
 // degenerates to a TI-biased listing — visible on every non-TI
 // /cerca-lavoro-{canton}/ page until shards land. Aggregator keeps the full list.
 if (shardJobs.length === 0) {
 const legacy = await loadLegacyLocaleJobs();
 const legacyArr = Array.isArray(legacy) ? legacy : [];
 // legacyArr is the unscoped locale-wide pool. Pass it as the second
 // arg so the cross-canton fallback layer can search it when the
 // canton-scoped result set is empty (see `filteredJobs` cross-canton
 // tier). Only meaningful when targetCanton isn't the aggregator —
 // for the aggregator the scope IS already everywhere.
 const isAggregate = targetCanton === AGGREGATE_CANTON_CODE;
 await finalize(
  scopeJobsToCanton(legacyArr, targetCanton),
  isAggregate ? undefined : legacyArr,
  { deferCommit: deferAuthoritativeCommit, clearFullLoadPending: deferAuthoritativeCommit },
 );
 fullLoadCommitQueued = deferAuthoritativeCommit;
 return;
 }

 await finalize(shardJobs as unknown as JobListing[], undefined, {
  deferCommit: deferAuthoritativeCommit,
  clearFullLoadPending: deferAuthoritativeCommit,
 });
 fullLoadCommitQueued = deferAuthoritativeCommit;
 } catch (err: unknown) {
 // Nothing to replace the first page with: an empty commit would wipe it.
 console.warn('Failed to load the job catalogue:', err);
 reportCaughtError(err, 'jobBoard.loadJobs.legacy');
 if (!cancelled) {
 catalogFailed = true;
 setCatalogLoadFailed(true);
 setJobsLoading(false);
 }
 }
 } finally {
 // Authoritative index settled (or failed) — the count is no longer
 // provisional, so search/company views can stop holding the skeleton.
 if (!cancelled && !fullLoadCommitQueued && !catalogFailed) {
  const clearFullLoadPending = (): void => setFullLoadPending(false);
  if (deferAuthoritativeCommit) startTransition(clearFullLoadPending);
  else clearFullLoadPending();
 }
 }
 };

 // On a seeded detail page (window.__JOB_SEED__) the first paint already has its
 // job, and the full canton index only powers below-the-fold related-jobs +
 // counters. Defer that fetch/parse to idle so it never competes with the detail
 // page's LCP/INP (#1516 item1). Listing routes have no seed → the index IS the
 // above-the-fold content → load it immediately. Mirrors the requestIdleCallback+
 // timeout fallback pattern used in hooks/useUIState.ts.
 if (seededJob) {
 const w = window as unknown as {
 requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
 cancelIdleCallback?: (handle: number) => void;
 };
 if (typeof w.requestIdleCallback === 'function') {
 const handle = w.requestIdleCallback(() => { if (!cancelled) void run(); }, { timeout: 3000 });
 return () => { cancelled = true; w.cancelIdleCallback?.(handle); };
 }
 const timer = setTimeout(() => { if (!cancelled) void run(); }, 200);
 return () => { cancelled = true; clearTimeout(timer); };
 }

 void run();
 return () => {
 cancelled = true;
  cancelCatalogBackgroundWait?.();
 };
 }, [locale, initialFilterCanton, catalogAttempt]);

 const categories: { value: JobCategory | 'all'; labelKey: string }[] = [
 { value: 'all', labelKey: 'jobBoard.filter.all' },
 { value: 'tech', labelKey: 'jobBoard.filter.tech' },
 { value: 'finance', labelKey: 'jobBoard.filter.finance' },
 { value: 'health', labelKey: 'jobBoard.filter.health' },
 { value: 'engineering', labelKey: 'jobBoard.filter.engineering' },
 { value: 'admin', labelKey: 'jobBoard.filter.admin' },
 { value: 'hospitality', labelKey: 'jobBoard.filter.hospitality' },
 { value: 'sales', labelKey: 'jobBoard.filter.sales' },
 { value: 'other', labelKey: 'jobBoard.filter.other' },
 ];

 const contracts: { value: ContractType | 'all'; labelKey: string }[] = [
 { value: 'all', labelKey: 'jobBoard.contract.all' },
 { value: 'full-time', labelKey: 'jobBoard.contract.fullTime' },
 { value: 'part-time', labelKey: 'jobBoard.contract.partTime' },
 { value: 'temporary', labelKey: 'jobBoard.contract.temporary' },
 { value: 'contract', labelKey: 'jobBoard.contract.contract' },
 { value: 'internship', labelKey: 'jobBoard.contract.internship' },
 ];

 const dateRanges: { value: DateRange; labelKey: string }[] = [
 { value: 'all', labelKey: 'jobBoard.dateRange.all' },
 { value: '24h', labelKey: 'jobBoard.dateRange.24h' },
 { value: '3d', labelKey: 'jobBoard.dateRange.3d' },
 { value: '7d', labelKey: 'jobBoard.dateRange.7d' },
 { value: '30d', labelKey: 'jobBoard.dateRange.30d' },
 { value: '90d', labelKey: 'jobBoard.dateRange.90d' },
 ];

 const uniqueCompanies = useMemo(() => {
 const map = new Map<string, string>();
 for (const job of jobs) {
 const key = job.company.toLowerCase();
 if (!map.has(key)) map.set(key, job.company);
 }
 return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
 }, [jobs]);

 const uniqueLocalities = useMemo(() => {
 // Group localities by a diacritic/separator-insensitive key so spelling
 // variants (Zürich/Zurich, Genève/Geneve, Davos-Platz/Davos Platz) collapse
 // into a single option. `value` is the normalised key — the filter predicate
 // matches on the same key so the merged option still covers every variant.
 const groups = new Map<string, { count: number; spellings: Map<string, number> }>();
 for (const job of jobs) {
 const loc = (job.addressLocality || '').trim();
 if (loc && loc.length > 2) {
 const key = normalizeLocalityKey(loc);
 if (!key) continue;
 const g = groups.get(key) || { count: 0, spellings: new Map<string, number>() };
 g.count += 1;
 g.spellings.set(loc, (g.spellings.get(loc) || 0) + 1);
 groups.set(key, g);
 }
 }
 // Most common cities first; label = most frequent original spelling
 // (diacritic-bearing spelling wins ties so "Zürich" beats "Zurich").
 return Array.from(groups.entries())
 .sort((a, b) => b[1].count - a[1].count)
 .map(([value, g]) => {
 const label = Array.from(g.spellings.entries()).sort((a, b) => {
 if (b[1] !== a[1]) return b[1] - a[1];
 const aDia = a[0].normalize('NFD') !== a[0] ? 1 : 0;
 const bDia = b[0].normalize('NFD') !== b[0] ? 1 : 0;
 if (bDia !== aDia) return bDia - aDia;
 return a[0].localeCompare(b[0]);
 })[0][0];
 return { value, label };
 });
 }, [jobs]);
 // Quick location chips follow the canton on screen.
 const quickLocations = (initialFilterCanton || getDefaultCantonForVisit()) === 'TI'
  ? TICINO_QUICK_LOCATIONS
  : uniqueLocalities.slice(0, TICINO_QUICK_LOCATIONS.length);

 // City landing slugs use locale-independent keys (for example `basel` and
 // `geneve`). Prefer the spelling already present in the job data; the slug
 // itself is a safe cold-start fallback and remains a city value, never a
 // canton code.
 const boardRouteAlertLocation = useMemo(() => {
  if (!locationSlugFilter) return null;
  const match = uniqueLocalities.find((locality) => slugifyLocation(locality.label) === locationSlugFilter);
  if (match) return match.label;
  return locationSlugFilter
   .split('-')
   .filter(Boolean)
   .map((part) => `${part.charAt(0).toLocaleUpperCase('en')}${part.slice(1)}`)
   .join(' ');
 }, [locationSlugFilter, uniqueLocalities]);

 const selectedBoardAlertLocation = selectedLocation === 'all'
  ? null
  : normalizeJobAlertLocationValue(selectedLocation);
 const boardRouteAlertLocationValue = boardRouteAlertLocation
  ? normalizeJobAlertLocationValue(boardRouteAlertLocation)
  : null;
 const boardFilterAlertLocationConflict = Boolean(
  boardRouteAlertLocation
  && selectedLocation !== 'all'
  && normalizeJobAlertLocationValue(boardRouteAlertLocation) !== selectedBoardAlertLocation,
 );
 const boardFilterAlertLocations = boardRouteAlertLocationValue
  ? [boardRouteAlertLocationValue]
  : selectedBoardAlertLocation
   ? [selectedBoardAlertLocation]
   : [];

 const uniqueSectors = useMemo(() => jobSectorOptions(jobs, locale), [jobs, locale]);
 const selectedSectorFamily = selectedSector === 'all' ? null : jobSectorFamily(selectedSector);
 const selectedSectorName = selectedSectorFamily ? jobSectorFamilyLabel(selectedSectorFamily, locale) : '';

 const editorialLandingDescriptor = useMemo(
 () => resolveEditorialJobLandingDescriptor(initialJobSlug || ''),
 [initialJobSlug],
 );

 // Historic-slug (previousSlugs) → canonical-slug resolution, resolved from the
 // SHARDED slug map rather than from the listing payload. The slim index no
 // longer carries `previousSlugs`/`previousSlugsByLocale` (they duplicated
 // /data/jobs-slug-map/{00..ff}.json and were 41,8% of jobs-it-index.json —
 // see build-plugins/shared/slimJobIndex.ts), so `matchesRouteSlug` alone can
 // no longer match a renamed job by its old slug. The bridge effect below
 // fetches the ~16 KB shard covering the route slug and records the mapping
 // here; `lookupSlug` then finds the job by its CURRENT slug.
 //
 // Stored as an {alias, canonical} pair rather than a bare string so a stale
 // value from a previous navigation can never be applied to a different slug
 // (no reset effect needed — the pair simply stops matching).
 //
 // NB this is the SECOND line of defence, not the first: a hard load of an
 // indexed legacy URL lands on the SSG bridge page, which already bakes
 // `window.__BRIDGE_TARGET_SLUG__` (bridgeTargetSlug) into the HTML. This tier
 // covers SPA soft-navigation to an old slug and any bridge page served
 // without that global.
 const [aliasCanonical, setAliasCanonical] = useState<{ alias: string; canonical: string } | null>(null);

 const selectedJob = useMemo(() => {
 if (companySlugFilter || locationSlugFilter || searchSlugFilter || editorialLandingDescriptor) return null;
 if (!initialJobSlug) return null;
 // The SSG expired seed is authoritative for this URL. The live index can
 // still contain the same slug (for example after an archive/active-data
 // boundary), and letting it win here replaces the expired view during
 // hydration with the old active-job layout.
 if (isSeededExpiredDetail) return null;
 // When navigating via a previousSlug (bridge), use the current slug for job lookup
 const routeSlug = bridgeTargetSlug || initialJobSlug;
 const lookupSlug = aliasCanonical && aliasCanonical.alias === routeSlug
 ? aliasCanonical.canonical
 : routeSlug;
 // Primary lookup: the canton-scoped `jobs` array.
 const scoped = jobs.find((j) => matchesRouteSlug(j, lookupSlug));
 if (scoped) return scoped;
 // Cross-canton fallback: a legacy-TI bridge URL (`/cerca-lavoro-ticino/<slug>/`)
 // for a job that lives in another canton (e.g. BE) parses to jobBoardCanton='TI',
 // so `jobs` is scoped to TI and never contains the bridged job → it would fall
 // through to JobOrphanView ("Questo annuncio non è più disponibile") even though
 // the job is alive and its full content is pre-rendered. The locale-wide
 // `unscopedJobs` pool (loaded for cross-canton search) DOES contain it, so resolve
 // from there. This is deterministic (no dependency on the async bridge-rescue
 // fetch landing before the wholesale `setJobs` of the full load clobbers a merged
 // record), closing the timing race that intermittently showed the orphan banner.
 return unscopedJobs.find((j) => matchesRouteSlug(j, lookupSlug)) || null;
 }, [jobs, unscopedJobs, initialJobSlug, bridgeTargetSlug, aliasCanonical, companySlugFilter, locationSlugFilter, searchSlugFilter, editorialLandingDescriptor, isSeededExpiredDetail]);
 useSelectedJobChurnProbe(selectedJob, jobs, unscopedJobs);
 // JobPosting, FAQ, postal code and border crossings of the open ad.
 const { runtime: jobDetailRuntime, placeRuntime: jobPlaceRuntime, pending: jobDetailRuntimePending } = useJobDetailRuntime(selectedJob ? String(selectedJob.slug || selectedJob.id) : null);

 const houseAdContext = useMemo<HouseAdCreativeContext | null>(() => {
  const cantonCode = (selectedJob ? resolveJobCanton(selectedJob) : initialFilterCanton)?.toUpperCase();
  const localizedCanton = cantonCode && cantonCode !== AGGREGATE_CANTON_CODE
   ? getCantonDisplayName(cantonCode, locale)
   : undefined;
  const cantonLabel = localizedCanton && localizedCanton !== cantonCode ? localizedCanton : undefined;
  const filteredLocality = locationSlugFilter
   ? boardRouteAlertLocation
   : selectedLocation !== 'all'
    ? uniqueLocalities.find((locality) => locality.value === selectedLocation)?.label
    : undefined;

  if (selectedJob) {
   const role = sanitizeHouseAdContextLabel(sanitizeJobTitle(localizedJobDisplayTitle(selectedJob, locale)), 52);
   const place = sanitizeHouseAdContextLabel(selectedJob.addressLocality || cantonLabel, 36);
   return {
    source: 'job_detail',
    sector: resolveHouseAdImageSector(selectedJob.category, selectedJob.sector, role),
    ...(role ? { role } : {}),
    ...(place ? { place } : {}),
   };
  }

  const hasExplicitContext = selectedCategory !== 'all'
   || selectedSector !== 'all'
   || selectedLocation !== 'all'
   || Boolean(locationSlugFilter)
   || Boolean(initialFilterCanton && initialFilterCanton !== AGGREGATE_CANTON_CODE);
  if (!hasExplicitContext) return null;

  const categoryLabel = selectedCategory === 'all'
   ? undefined
   : sanitizeHouseAdContextLabel(t(`jobBoard.filter.${selectedCategory}`).replace(/^[^\p{L}\p{N}]+/u, ''), 40);
  const sectorLabel = selectedSector === 'all'
   ? undefined
   : sanitizeHouseAdContextLabel(selectedSectorName, 40);
  const place = sanitizeHouseAdContextLabel(filteredLocality || cantonLabel, 36);
  return {
   source: 'job_filter',
   sector: resolveHouseAdImageSector(selectedCategory, selectedSector, ''),
   ...((sectorLabel || categoryLabel) ? { role: sectorLabel || categoryLabel } : {}),
   ...(place ? { place } : {}),
  };
 }, [selectedJob, initialFilterCanton, locale, locationSlugFilter, boardRouteAlertLocation, selectedLocation, uniqueLocalities, selectedCategory, selectedSector, t, translationRevision]);

 // Profession landing links use `?alert=1`; query state is reliable even if
 // SPA boot has already discarded the URL hash. Queue the open request before
 // the lazy form mounts, then remove the one-shot parameter from the URL.
 useEffect(() => {
  if (!canOpenJobBoardAlertOnRoute({
   requestHandled: returnVisitAlertRequestHandledRef.current,
   alertsEnabled: enableJobAlerts,
   initialJobSlug,
   locationSlugFilter,
   hasSelectedJob: Boolean(selectedJob),
  })) return;
  if (typeof window === 'undefined' || !hasJobBoardAlertOpenRequest(window.location.search)) return;
  returnVisitAlertRequestHandledRef.current = true;
  jobBoardSearchResumeInteractionRef.current = true;
  openJobAlertForm(searchQuery.trim() || undefined);
  syncQueryParamsToUrl({ alert: null });
 }, [enableJobAlerts, initialJobSlug, locationSlugFilter, selectedJob, searchQuery]);

 // Cross-canton bridge resolution: when a bridge URL (e.g.
 // /cerca-lavoro-ticino/<old-slug>/) points to a job that now lives in a
 // canton not included in the initial referrer-aware load (e.g. AI), the
 // slim `jobs` array won't contain it and the SPA would otherwise fall
 // through to `JobOrphanView` even though the job is alive. The static
 // crawler-facing fallback (pre-rendered) shows the correct content, so
 // there's an unacceptable mismatch between first-paint and hydration.
 //
 // Resolution order (cheapest → fattest):
 //   1. fetchJobsForCanton(canton) — per-canton shard. As of 2026-05-19 the
 //      shards are NOT built in CI (the SPA's primary path is the legacy
 //      slim locale index), so this returns [] every time on prod. Still
 //      attempted first in case the shard pipeline lands later.
 //   2. /data/jobs-${locale}-index.json — full locale corpus (~5 MB,
 //      already on the GHPages mirror, often warm in HTTP cache). Filter
 //      by `meta.id` for the single target job, merge that one record.
 const [bridgeFetchAttempted, setBridgeFetchAttempted] = useState<string | null>(null);
 useEffect(() => {
 if (jobsLoading) return;
 if (!initialJobSlug) return;
 if (selectedJob) return;
 const targetSlug = bridgeTargetSlug || initialJobSlug;
 if (bridgeFetchAttempted === targetSlug) return;
 let cancelled = false;
 (async () => {
 try {
 await ensureJobSlugEntriesLoaded([targetSlug]);
 if (cancelled) return;
 const meta = getJobMetaForSlug(targetSlug);
 // Historic-slug resolution (see `aliasCanonical` above). The shard just
 // fetched carries every previousSlugs* alias as a lookup key, so if this
 // route slug is a legacy alias we now know the job's CURRENT slug —
 // record it so `selectedJob` can find the job in the already-loaded
 // `jobs`/`unscopedJobs` arrays. This runs BEFORE the canton/id guard
 // below on purpose: a renamed job in an ALREADY-LOADED canton hits that
 // guard's early return, and without this line an indexed legacy URL
 // would fall through to JobOrphanView.
 const canonicalSlug = meta?.canonicalSlug;
 if (canonicalSlug && canonicalSlug !== targetSlug) {
 setAliasCanonical({ alias: targetSlug, canonical: canonicalSlug });
 }
 if (!meta?.canton || !meta?.id) return;
 // Skip only when we already hold THIS job — then there is nothing to
 // resolve. (Before per-canton shards landed this tested "do we hold any
 // job from that canton", inferring the target must be expired. That
 // inference breaks once `jobs` IS the canton shard: a shard served from a
 // slightly stale CDN copy, or a job whose `canton` differs between the
 // slug map and the index, both satisfy "same canton present" while the
 // target is absent — and the effect would return without ever attempting
 // the full-index fallback below, dropping a live indexed job onto
 // JobOrphanView. Matching on the stable id confirms presence instead of
 // guessing it.)
 const cantonCode = meta.canton;
 if (jobs.some((j) => j.id === meta.id)) return;
 let extra: ReadonlyArray<unknown> = await fetchJobsForCanton(cantonCode, locale);
 if (cancelled) return;
 if (!Array.isArray(extra) || extra.length === 0) {
 // Shard unavailable — fall back to the slim locale index (the
 // SPA's primary loader path). Filter to just the target job by
 // stable id so we don't replace `jobs` wholesale.
 try {
 const all = await fetchAllJobs(locale);
 const targetId = meta.id;
 const match = all.find((j: { id?: string }) => j?.id === targetId);
 if (match) extra = [match];
 // Seed the locale-wide pool so the `selectedJob` unscoped fallback can
 // resolve this (and any other) cross-canton bridge job deterministically,
 // independent of whether the canton-scoped `jobs` array retains the merge.
 if (!cancelled && all.length > 0) {
 setUnscopedJobs((prev) => prev.length > 0
 ? prev
 : dedupeJobsForListing(all.map((job: unknown) => normalizeIncomingJob(job))));
 }
 } catch {
 // Slim-index fetch failure — leave extra empty, fall through.
 }
 }
 if (cancelled || !Array.isArray(extra) || extra.length === 0) return;
 setJobs((prev) => {
 const seen = new Set(prev.map((j) => j.id));
 const merged = [...prev];
 for (const j of extra) {
 const candidate = j as { id?: string };
 if (candidate.id && !seen.has(candidate.id)) merged.push(j as unknown as JobListing);
 }
 return merged;
 });
 } catch {
 // Silently ignore — JobOrphanView is the acceptable fallback.
 } finally {
 if (!cancelled) setBridgeFetchAttempted(targetSlug);
 }
 })();
 return () => { cancelled = true; };
 }, [jobsLoading, initialJobSlug, selectedJob, bridgeTargetSlug, bridgeFetchAttempted, jobs, locale]);

 // FRO-detail-split: Lazily enrich slim job with per-job detail data (~15KB)
 // instead of fetching the full locale file (~11MB). Merges detail fields into
 // the jobs state so selectedJob recomputes with complete data automatically.
 const selectedJobId = selectedJob?.id ?? null;
 const seededEmployerHub = readSeededEmployerHub(selectedJobId);
 const selectedJobSlug = selectedJob?.slug ?? null;
 useEffect(() => {
 if (!selectedJobId) return;
 setEnrichmentLoading(true);
 // Pass the slug so a stale seed id (URL-rotation drift between the baked
 // __JOB_SEED__ and the regenerated detail files) falls back to slug→live-id
 // resolution instead of leaving the body empty. See fetchJobDetailResilient.
 fetchJobDetailResilient(selectedJobId, selectedJobSlug).then((detail) => {
 if (Object.keys(detail).length === 0) return;
 const merge = (prev: JobListing[]) => (prev.some((j) => j.id === selectedJobId)
 ? prev.map((j) => (j.id === selectedJobId ? { ...j, ...detail } : j))
 : prev);
 setJobs(merge);
 setUnscopedJobs(merge);
 }).catch(() => {
 // Silently ignore — slim data already shown, detail enrichment is best-effort
 }).finally(() => {
 setEnrichmentLoading(false);
 });
 }, [selectedJobId, selectedJobSlug]);

 // Job-detail alert prompt — gating + 1.5 s reveal timer.
 // Trigger: single-job-detail view, logged-in user with email, feature flag on,
 // localStorage gating allows it, AND no existing alert covers this category.
 const isJobDetailView = selectedJob !== null;
 // A job page keeps its own address: only the list writes its filters there.
 useEffect(() => {
  if (isJobDetailView) return;
  syncQueryParamsToUrl(jobListUrlParams({ location: selectedLocation, dateRange: selectedDateRange, sort: sortMode }));
 }, [isJobDetailView, selectedLocation, selectedDateRange, sortMode]);
 const candidateProposalId = selectedJob ? candidateProposalIdFromSearch(locationSearch || '') : null;
 const candidateProposalJobPanel = selectedJob && !selectedJob.addressInDetail && candidateProposalId && (
  <Suspense fallback={null}>
   <CandidateProposalJobPanel jobId={String(selectedJob.id)} jobUrl={selectedJob.applyUrl || selectedJob.url || ''} proposalId={candidateProposalId}
    user={authUser} authLoading={authLoading} onSignIn={onGoogleAuthRequired} />
  </Suspense>
 );
 const conciergeAction = useConciergeProposalAction({ user: authUser, authLoading, onRequireAuth, locale, search: locationSearch });
 const selectedJobAction = selectedJob ? resolveJobActionDestination(selectedJob) : null;
 const selectedJobActionIsNonApplication = Boolean(
  selectedJobAction && selectedJobAction.kind !== 'application',
 );
 const selectedJobActionLabel = jobActionLabel(
  selectedJobAction?.kind || 'application',
  locale,
  t(conciergeAction.active ? conciergeAction.labelKey : 'jobBoard.apply'),
 );
 // Facebook can expose the account address only through providerData. The
 // alert prompt and every CTA below use this value to decide whether the user
 // can create directly, so keep the same resolver as JobAlertForm/App.
 const userEmail = getAuthEmail(authUser);
 const userId = authUser?.uid || null;
 const assistedApplicationOrderId = readAssistedApplicationOrderId();
 const assistedApplicationReviewToken = readReviewToken();
 // Preload only where "Candidati" is actually reachable: anonymous visitors
 // see the login gate instead of the CTA, so a request for them could never
 // be shown and would only inflate the unit's unfilled requests.
 // "Candidati" on this job would open the rewarded offer (see handleApply).
 const offersRewardedApplication = (job: JobListing) => !conciergeAction.active
  && authResolved
  && hasAccess
  && assistedApplicationVariant === 'rewarded_ad'
  && !killSwitches.rewardedApplicationAd
  && isExternalApplicationJob(job)
  && getRewardedApplicationAccessExpiresAt() === null;
 const shouldPreloadRewardedApplicationAd = Boolean(
  isJobDetailView && selectedJob && offersRewardedApplication(selectedJob),
 );
 // The Candidati click is the visitor's opt-in to the rewarded video, which
 // then opens without a second click. Google's rewarded-web policy requires
 // that choice to be informed, so every labelled Candidati CTA that will open
 // the video says so.
 const rewardedCtaDisclosure = selectedJob
  && !conciergeAction.active
  && isExternalApplicationJob(selectedJob)
  && assistedApplicationVariant === 'rewarded_ad'
  && !killSwitches.rewardedApplicationAd
  && getRewardedApplicationAccessExpiresAt() === null
  ? t('jobBoard.assisted.rewardedTitle')
  : null;
 useEffect(() => {
  if (!shouldPreloadRewardedApplicationAd) return;
 // Start the auction as soon as an eligible, consented detail renders: a
 // creative that is already ready when "Candidati" is clicked opens with no
 // wait. A click that finds the request still pending or already ended gets
 // its own auction from the offer (requestRewardedWebAd), and the video opens
 // on rewardedSlotReady: GPT does not require a live user activation for
 // makeRewardedVisible(), measured on production with the activation expired.
 if (isAdsConsentGranted()) preloadRewardedWebAd();
 const unsubscribe = onAdsConsentChange((value) => {
   if (value === 'granted') preloadRewardedWebAd();
 });
 return () => {
   unsubscribe();
 };
 }, [shouldPreloadRewardedApplicationAd]);
 const assistedExposureKeysRef = useRef(new Set<string>());
 useEffect(() => {
  if (shouldBypassAssistedApplicationExperiment || !assistedApplicationVariantReady || !selectedJob || !isExternalApplicationJob(selectedJob)) return;
  const exposureKey = `${selectedJob.id}:${assistedApplicationVariant}`;
  if (assistedExposureKeysRef.current.has(exposureKey)) return;
  assistedExposureKeysRef.current.add(exposureKey);
  trackAssistedApplicationEvent(
   'experiment_assigned',
   assistedApplicationJobContext(selectedJob, assistedApplicationVariant),
  );
 }, [assistedApplicationVariant, assistedApplicationVariantReady, selectedJob, shouldBypassAssistedApplicationExperiment]);
 const appliedAlertSurfaceVisible = Boolean(
  appliedJobId && selectedJob && appliedJobId === selectedJob.id,
 );
 // Publisher ads expose a stable job id for the hard `specificJobId` matcher
 // pin. The same detail CTA is reused after apply; ordinary listings fall back
 // to keyword+canton criteria.
 const isPublisherAd = Boolean((selectedJob as { publisherJobId?: string | null } | null)?.publisherJobId);
 // V11: the half of the page comes with the served HTML. On a page reached
 // inside the app there is none, and the detail stays as it is without the trial.
 const servedSimilarTopGroup = useStaticPageFrame()?.similarTopGroup;
 const similarTopGroup = (isJobDetailView && servedSimilarTopGroup) || null;
 const similarTopShown = similarTopGroup === 'test';
 const similarTopExposedRef = useRef(false);
 useEffect(() => {
  if (!similarTopGroup || !authResolved || shouldBypassAssistedApplicationExperiment) return undefined;
  Analytics.setJobSimilarTopVariant(similarTopGroup);
  // One document serves one page: coming back to it is not a second exposure.
  if (!similarTopExposedRef.current) {
   similarTopExposedRef.current = true;
   Analytics.trackJobSimilarTopExposure(similarTopGroup, selectedJob?.slug || '');
  }
  return () => Analytics.setJobSimilarTopVariant(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the slug only labels the first exposure
 }, [similarTopGroup, authResolved, shouldBypassAssistedApplicationExperiment]);
 const detailAlertKeyword = selectedJob
  ? (t(categoryTranslationKey(selectedJob)) || '').trim()
  : '';
 const detailAlertEligible = useJobAlertEligibility({
  enabled: enableJobAlerts && Boolean(
   selectedJob && (isPublisherAd || ((appliedAlertSurfaceVisible || similarTopShown) && detailAlertKeyword)),
  ),
  authResolved,
  userId,
  keyword: detailAlertKeyword,
  surface: 'job_detail_button',
 });
 const detailAlertButtonVisible = Boolean(
  enableJobAlerts
  && isJobDetailView
  && selectedJob
  && (isPublisherAd || ((appliedAlertSurfaceVisible || similarTopShown) && detailAlertKeyword))
  && userId
  && userEmail
  && detailAlertEligible === true,
 );

 // Job-match profile, part 2: merge in the newsletter_subscribers doc's
 // sector_interest/location_interest for logged-in subscribers (issue #3648
 // asks for "SalarySurvey / preferenze newsletter" as combined profile
 // sources — public Firestore read per firestore.rules, no new auth needed).
 // Fills gaps only: an explicit SalarySurvey answer always wins.
 useEffect(() => {
 if (!enablePersonalization || !authResolved || !userEmail) return;
 let cancelled = false;
 (async () => {
 try {
 const [{ getFirestore, doc, getDoc }, { getApp }] = await Promise.all([
 import('firebase/firestore'),
 import('@/services/firebase'),
 ]);
 const snap = await getDoc(doc(getFirestore(await getApp()), 'newsletter_subscribers', userEmail.toLowerCase()));
 if (cancelled || !snap.exists()) return;
 const data = snap.data() as Record<string, unknown>;
 const newsletterSignals = {
 sector_interest: typeof data.sector_interest === 'string' ? data.sector_interest : null,
 job_category: typeof data.job_category === 'string' ? data.job_category : null,
 location_interest: typeof data.location_interest === 'string' ? data.location_interest : null,
 geo_city: typeof data.geo_city === 'string' ? data.geo_city : null,
 };
 setJobMatchProfile((prev) => mergeNewsletterSignals(prev, newsletterSignals));
 } catch {
 // best-effort — ranking falls back to the SalarySurvey-only profile (or none)
 }
 })();
 return () => { cancelled = true; };
 }, [enablePersonalization, authResolved, userEmail]);

 // ── Job-match alert CTA (issue #3650, JM3) ──────────────────────────────
 // "Avvisami per ruoli come questo" pre-fills a job alert straight from the
 // JM1 profile (sector/canton, services/jobMatchProfile.ts) instead of
 // sending the user through JobAlertForm to re-enter filters they've
 // already given us. Category comes from the same sector→category table
 // computePersonalScore already uses (SURVEY_SECTOR_TO_CATEGORY), so the
 // CTA's keyword always matches the "Personalizzato per te" scoring it sits
 // next to. Canton is only used as a hard filter when it's a real 2-letter
 // canton code — the newsletter-merge signal above can carry a free-text
 // city instead (see mergeNewsletterSignals), which would silently produce
 // a zero-match alert if used as-is.
 const jobMatchAlertCategoryKey = useMemo(() => {
 const sector = jobMatchProfile?.sector;
 if (!sector) return null;
 const mapped = SURVEY_SECTOR_TO_CATEGORY[sector] ?? sector;
 return mapped in CATEGORY_EMOJI ? (mapped as JobCategory) : null;
 }, [jobMatchProfile]);

 const jobMatchAlertCategoryLabel = jobMatchAlertCategoryKey
 ? t(`jobBoard.filter.${jobMatchAlertCategoryKey}`)
 : '';

 const jobMatchAlertCantonCode = useMemo(() => {
 const canton = jobMatchProfile?.canton;
 if (!canton) return null;
 const upper = canton.trim().toUpperCase();
 return (CANTON_CODES as readonly string[]).includes(upper) ? upper : null;
 }, [jobMatchProfile]);

 // null = still checking (existing alerts / quota), false = hide (already
 // subscribed to this category or at the 3-alert cap), true = show.
 const [jobMatchAlertEligible, setJobMatchAlertEligible] = useState<boolean | null>(null);
 // Bug F (review PR #4338): onSubscribed used to call setJobMatchAlertEligible(false)
 // synchronously, unmounting JobMatchAlertCta in the same batch as its own
 // setStatus('success') — the "Alert attivato ✓" checkmark never painted. Delay
 // the hide so the child's success state has time to render first.
 const jobMatchAlertHideTimerRef = useRef<number | null>(null);

 useEffect(() => {
 setJobMatchAlertEligible(null);
 if (!enablePersonalization || !enableJobAlerts || !jobMatchAlertCategoryLabel || !userId || !userEmail) return;
 let cancelled = false;
 (async () => {
 try {
 const { getUserAlerts, findMatchingAlertForCategory, MAX_ALERTS_PER_USER } = await import(
 '@/services/jobAlertService'
 );
 // Shared, session-scoped cache (review PR #4338, bug G) — see the
 // module-level comment near fetchUserAlertsCached above.
 const existing = await fetchUserAlertsCached(userId, getUserAlerts);
 if (cancelled) return;
 const alreadySubscribed = Boolean(findMatchingAlertForCategory(existing, jobMatchAlertCategoryLabel));
 const quotaFull = existing.length >= MAX_ALERTS_PER_USER;
 setJobMatchAlertEligible(!alreadySubscribed && !quotaFull);
 } catch {
 // best-effort — hide the CTA rather than risk a duplicate/broken alert
 if (!cancelled) setJobMatchAlertEligible(false);
 }
 })();
 return () => {
 cancelled = true;
 // Clear any pending post-subscribe hide (Bug F) so a stale timer never
 // fires against a freshly re-evaluated CTA, and so it's cleared on unmount.
 if (jobMatchAlertHideTimerRef.current !== null) {
 window.clearTimeout(jobMatchAlertHideTimerRef.current);
 jobMatchAlertHideTimerRef.current = null;
 }
 };
 }, [enablePersonalization, enableJobAlerts, jobMatchAlertCategoryLabel, userId, userEmail]);

 const jobMatchAlertVisible = Boolean(
 enablePersonalization && enableJobAlerts && jobMatchAlertCategoryLabel && userId && userEmail && jobMatchAlertEligible,
 );

 // Impression is emitted by <JobMatchAlertCta onImpression> when the CTA is
 // genuinely on screen — NOT from an effect keyed on "is rendered". This block
 // renders inside a job list most visitors never scroll to, and the mount-based
 // version reported 300 impressions with 0 clicks and 0 conversions over 14d,
 // inflating the alert_funnel_conversion denominator (issue #5039).

 // ── Saved-jobs alert nudge (#4467, epic #4465) ───────────────────────────
 // At ≥SAVED_JOBS_NUDGE_THRESHOLD saved jobs, offer an email alert prefilled
 // with the dominant category/canton of the saved list. Non-invasive: fixed
 // toast (zero CLS), at most once per SPA session, 14-day cooldown after an
 // explicit dismiss, terminal after accept (gating in
 // services/savedJobsService.ts). Known users (userId+email) get a true
 // one-tap subscribe; anonymous users are routed to the always-mounted
 // JobAlertForm, which owns the auth/email-capture flow.
 useEffect(() => {
 if (!enableJobAlerts) return;
 if (savedNudgeArmedRef.current) return;
 if (savedJobs.length < SAVED_JOBS_NUDGE_THRESHOLD) return;
 if (!shouldShowSavedJobsNudge(savedJobs.length, loadNudgeState(), new Date())) return;
 const { category, cantonCode } = deriveSavedJobsAlertCriteria(savedJobs);
 if (!category || !(category in CATEGORY_EMOJI)) return;
 const label = t(`jobBoard.filter.${category}`);
 if (!label) return;
 let cancelled = false;
 let timerId: number | null = null;
 (async () => {
 // Known users: skip when an existing alert already covers the dominant
 // category, or the 3-alert quota is full (same eligibility checks as
 // the job-match pill above, same session-scoped cache).
 if (userId && userEmail) {
 try {
 const { getUserAlerts, findMatchingAlertForCategory, MAX_ALERTS_PER_USER } = await import(
 '@/services/jobAlertService'
 );
 const existing = await fetchUserAlertsCached(userId, getUserAlerts);
 if (cancelled) return;
 if (findMatchingAlertForCategory(existing, label) || existing.length >= MAX_ALERTS_PER_USER) return;
 } catch {
 return; // best-effort — skip rather than risk a duplicate/broken alert
 }
 }
 if (cancelled) return;
 timerId = window.setTimeout(() => {
 if (cancelled) return;
 savedNudgeArmedRef.current = true;
 setSavedNudge({ categoryLabel: label, cantonCode, savedCount: savedJobs.length, category });
 // `nudge_shown` fires from the nudge's own `onShown` (below), not here:
 // the toast queues for a popupQueue slot, so this is the moment it was
 // ARMED, not the moment it was seen.
 }, SAVED_NUDGE_SHOW_DELAY_MS);
 })();
 return () => {
 cancelled = true;
 if (timerId !== null) window.clearTimeout(timerId);
 };
 }, [enableJobAlerts, savedJobs, userId, userEmail]);

 const handleSavedNudgeClose = useCallback(() => setSavedNudge(null), []);

 // Fired on the accept TAP (known + anonymous) — the funnel step between
 // nudge_shown and alert_created.
 const handleSavedNudgeAcceptTapped = useCallback(() => {
 Analytics.trackEvent('nudge_accepted', {
 nudge: 'saved_jobs_alert',
 method: userId && userEmail ? 'one_tap' : 'form_redirect',
 });
 }, [userId, userEmail]);

 // One-tap create succeeded (known users only).
 const handleSavedNudgeAccepted = useCallback(() => {
 saveNudgeState(recordNudgeAccepted(loadNudgeState(), new Date()));
 invalidateUserAlertsCache();
 Analytics.trackEvent('alert_created', {
 source: 'saved_jobs_nudge',
 alert_keywords: savedNudge?.categoryLabel || '(none)',
 alert_canton: savedNudge?.cantonCode || '(none)',
 });
 Analytics.trackJobAlertCreated({
 keywords: savedNudge?.categoryLabel || '',
 location: savedNudge?.cantonCode || '',
 frequency: 'weekly',
 surface: 'saved_jobs_nudge',
 });
 }, [savedNudge]);

 const handleSavedNudgeDismissed = useCallback(() => {
 saveNudgeState(recordNudgeDismissed(loadNudgeState(), new Date()));
 Analytics.trackEvent('nudge_dismissed', { nudge: 'saved_jobs_alert' });
 }, []);

 // ── Job-board filter alert CTA (issue #4298) ─────────────────────────────
 // Same one-tap pattern as the job-match pill above, but driven by the
 // board's OWN active filters (profession dropdown + free-text search +
 // canton route) instead of the inferred JM1 profile — for a visitor who
 // filtered the list themselves without a personalization signal yet. List
 // view only; job-detail already has its own one-tap surfaces.
 const boardFilterAlertCantonCode = useMemo(() => {
 // Same route-driven resolution the data-loading effect uses (initialFilterCanton
 // → referrer-based default), not the JM1 survey profile the job-match pill uses.
 const canton = initialFilterCanton || getDefaultCantonForVisit();
 return canton && canton !== AGGREGATE_CANTON_CODE ? canton : null;
 }, [initialFilterCanton]);

 const boardFilterAlertSectorLabel = useMemo(() => {
 if (selectedSector === 'all') return '';
 return selectedSectorName;
 }, [selectedSector, selectedSectorName]);

 const boardFilterAlertContext = selectedCategory !== 'all'
 ? 'category'
 : selectedSector !== 'all'
 ? 'sector'
 : 'search';

 const boardFilterAlertKeywordLabel = useMemo(() => {
 const categoryLabel = selectedCategory !== 'all' ? t(`jobBoard.filter.${selectedCategory}`) : '';
 // Prefer the category label — validated taxonomy, same source the
 // job-detail one-tap prompt already uses. The sector label is the next
 // strongest signal; free-text search remains the fallback.
 return categoryLabel || boardFilterAlertSectorLabel || searchQuery.trim();
 }, [boardFilterAlertSectorLabel, searchQuery, selectedCategory, t, translationRevision]);

 // null = still checking (existing alerts / quota), false = hide, true = show.
 const [boardFilterAlertEligible, setBoardFilterAlertEligible] = useState<boolean | null>(null);
 // Bug F (review PR #4338): onSubscribed used to call setBoardFilterAlertEligible(false)
 // synchronously, unmounting JobBoardFilterAlertCta in the same batch as its own
 // setStatus('success') — the "Alert attivato ✓" checkmark never painted. Delay
 // the hide so the child's success state has time to render first.
 const boardFilterAlertHideTimerRef = useRef<number | null>(null);

 useEffect(() => {
 setBoardFilterAlertEligible(null);
 if (!enableJobAlerts || !boardFilterAlertKeywordLabel || !userId || !userEmail || isJobDetailView) return;
 let cancelled = false;
 (async () => {
 try {
 const { getUserAlerts, findMatchingAlertForCategory, MAX_ALERTS_PER_USER } = await import(
 '@/services/jobAlertService'
 );
 // Shared, session-scoped cache (review PR #4338, bug G) — dedupes the
 // Firestore read across every debounced search-text keystroke, which
 // previously re-ran this whole effect on every character typed. See the
 // module-level comment near fetchUserAlertsCached above.
 const existing = await fetchUserAlertsCached(userId, getUserAlerts);
 if (cancelled) return;
 const alreadySubscribed = Boolean(findMatchingAlertForCategory(existing, boardFilterAlertKeywordLabel));
 const quotaFull = existing.length >= MAX_ALERTS_PER_USER;
 if (alreadySubscribed) Analytics.trackJobAlertCtaSkipped('job_board_filters', 'already_subscribed');
 else if (quotaFull) Analytics.trackJobAlertCtaSkipped('job_board_filters', 'quota_full');
 setBoardFilterAlertEligible(!alreadySubscribed && !quotaFull);
 } catch {
 // best-effort — hide the CTA rather than risk a duplicate/broken alert
 if (!cancelled) setBoardFilterAlertEligible(false);
 }
 })();
 return () => {
 cancelled = true;
 // Clear any pending post-subscribe hide (Bug F) so a stale timer never
 // fires against a freshly re-evaluated CTA, and so it's cleared on unmount.
 if (boardFilterAlertHideTimerRef.current !== null) {
 window.clearTimeout(boardFilterAlertHideTimerRef.current);
 boardFilterAlertHideTimerRef.current = null;
 }
 };
 }, [enableJobAlerts, boardFilterAlertKeywordLabel, userId, userEmail, isJobDetailView]);

 const boardFilterAlertVisible = Boolean(
  enableJobAlerts && boardFilterAlertKeywordLabel && !isJobDetailView && !boardFilterAlertLocationConflict && (
 (userId && userEmail && boardFilterAlertEligible) || (!userId || !userEmail)
 ),
 );

 // Same as the job-match pill above: the impression comes from
 // <JobBoardFilterAlertCta onImpression> on real viewport visibility (#5039).

 const jobReadingIntent = useJobReadingIntent(String(selectedJob?.id || initialJobSlug || 'job-list'));
 useEffect(() => {
  const onOtherPrompt = (event: Event) => {
   if ((event as CustomEvent).detail !== 'job-detail-alert-prompt') setJobDetailPromptVisible(false);
  };
  window.addEventListener('ft-job-alert-prompt-shown', onOtherPrompt);
  return () => window.removeEventListener('ft-job-alert-prompt-shown', onOtherPrompt);
 }, []);
 useEffect(() => {
 if (!jobReadingIntent || !canShowJobAlertPrompt() || !canShowPromotionalPrompt()) return;
 if (!isJobDetailView || !selectedJob) return;
 if (!enableJobAlerts) return;
 // That page has its one invite under the similar offers.
 if (similarTopShown) return;
 if (!userId || !userEmail) {
 // Diagnostic: a visitor who arrived on a newsletter autologin link but is
 // still anonymous here means the autologin never completed — the exact
 // failure that silently drops the prompt. Scoped to that cohort (not every
 // anonymous SEO view) so it stays a low-volume, high-signal event.
 // Guard: if the CF exchange is still in flight, defer — user may authenticate
 // shortly. Without this, the effect fires with userId=null before the exchange
 // settles, emitting a false no_auth for sessions that later succeed.
 if (newsletterAutologinInFlight) return;
 if (wasNewsletterAutologinAttempted()) {
 Analytics.trackJobAlertCtaSkipped('job_detail_prompt', 'no_auth');
 }
 return;
 }
 const categoryKey = categoryTranslationKey(selectedJob);
 const localizedCategory = (t(categoryKey) || '').trim();
 if (!localizedCategory) return;

 let cancelled = false;
 let timerId: number | null = null;

 (async () => {
 const [{ loadGatingState, shouldShowPrompt }, { getUserAlerts, findMatchingAlertForCategory, normalizeKeyword, MAX_ALERTS_PER_USER }] = await Promise.all([
 import('@/services/jobDetailAlertGating'),
 import('@/services/jobAlertService'),
 ]);
 if (cancelled) return;

 const state = loadGatingState();
 const normalized = normalizeKeyword(localizedCategory);
 if (!shouldShowPrompt(state, new Date(), normalized)) {
 Analytics.trackJobAlertCtaSkipped('job_detail_prompt', 'gating_capped');
 return;
 }

 let existing: Awaited<ReturnType<typeof getUserAlerts>>;
 try {
 // Shared, session-scoped cache (review PR #4338, bug G) — same
 // getUserAlerts(userId) read the job-match-pill/board-filter CTAs
 // already cache; reusing it here dedupes the Firestore read when
 // multiple surfaces resolve for the same user in one session. The
 // shown-once analytics guard is intentionally NOT applied to this
 // surface (see the module-level comment near trackJobAlertCtaShownOnce
 // above) — only the fetch is shared.
 existing = await fetchUserAlertsCached(userId, getUserAlerts);
 } catch {
 // Fail closed — never badger users on a degraded network. Emit a skip
 // signal so this silent drop shows up in GA4 (was an invisible 0-impression).
 Analytics.trackJobAlertCtaSkipped('job_detail_prompt', 'get_alerts_failed');
 return;
 }
 if (cancelled) return;
 if (findMatchingAlertForCategory(existing, localizedCategory, selectedJob.canton)) {
 Analytics.trackJobAlertCtaSkipped('job_detail_prompt', 'already_subscribed');
 return;
 }
 // P2: don't prompt when the user is already at their alert quota — the
 // one-tap subscribe path would throw inside createAlert and surface as
 // a silent `error` event (3 such events on 2026-05-13 traced to this).
 if (existing.length >= MAX_ALERTS_PER_USER) {
 Analytics.trackJobAlertCtaSkipped('job_detail_prompt', 'quota_full');
 return;
 }

 timerId = window.setTimeout(() => {
 if (cancelled || !canShowJobAlertPrompt() || !canShowPromotionalPrompt()) return;
 setJobDetailPromptCategory(localizedCategory);
 setJobDetailPromptVisible(true);
 // The impression is NOT fired here any more. The toast waits for a
 // popupQueue slot (components/shared/BottomPromptShell.tsx), so "we
 // decided to show it" and "it is on screen" are different events, and
 // counting the first would inflate the denominator of the one
 // job-alert surface that actually converts. It fires from the
 // prompt's `onShown` instead — see jobDetailPromptJsx below.
 }, 0);
 })();

 return () => {
 cancelled = true;
 if (timerId !== null) window.clearTimeout(timerId);
 };
 // Depend on selectedJob?.id, not the object: the detail enrichment fetch
 // replaces selectedJob with a new ref for the SAME job, which re-ran this
 // effect and cancelled the reveal timer before it could fire — the residual
 // flake after the 0 s change. A real navigation changes the id and still
 // re-runs / re-arms.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 }, [isJobDetailView, selectedJob?.id, enableJobAlerts, newsletterAutologinInFlight, userId, userEmail, t, jobReadingIntent, similarTopShown]);

 // Drop the applied receipt when the user moves to a different job / leaves the
 // detail view, so it never leaks onto an unrelated listing.
 useEffect(() => {
 if (appliedJobId && (!isJobDetailView || selectedJob?.id !== appliedJobId)) {
 setAppliedJobId(null);
 }
 }, [appliedJobId, isJobDetailView, selectedJob?.id]);

 // Auto-unmount the prompt if the user logs out or leaves the detail view.
 useEffect(() => {
 if (!jobDetailPromptVisible) return;
 if (!isJobDetailView || !userEmail || !userId || !jobReadingIntent) {
 setJobDetailPromptVisible(false);
 setJobDetailPromptCategory(null);
 }
 }, [isJobDetailView, jobDetailPromptVisible, userEmail, userId, jobReadingIntent]);

 const editorialJobTodayLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'today') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobTodayLandingModel({
 jobs,
 locale,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, locale]);

 const editorialOfficialGazetteLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'official-gazette') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobOfficialGazetteLandingModel({
 jobs,
 locale,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, locale]);

 const editorialLocationLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'location') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobLocationLandingModel({
 jobs,
 locale,
 countPending: jobsLoading || fullLoadPending,
 served: staticHubHead(),
 location: editorialLandingDescriptor.location,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, jobsLoading, fullLoadPending, locale]);

 const editorialLocationTypeLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'location-type') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobLocationTypeLandingModel({
 jobs,
 locale,
 location: editorialLandingDescriptor.location,
 typeKey: editorialLandingDescriptor.typeKey,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, locale]);

 const editorialLocationSectorLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'location-sector') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobLocationSectorLandingModel({
 jobs,
 locale,
 location: editorialLandingDescriptor.location,
 sectorKey: editorialLandingDescriptor.sectorKey,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, locale]);

 const editorialSectorRegionLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'sector-region') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobSectorRegionLandingModel({
 jobs,
 locale,
 sectorKey: editorialLandingDescriptor.sectorKey,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, locale]);

 const editorialNursesHubLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'nurses-hub') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobNursesHubLandingModel({
 jobs,
 locale,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, locale]);

 const editorialPartTimeLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'part-time') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobPartTimeLandingModel({
 jobs,
 locale,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, locale]);

 const editorialCareVariantLanding = useMemo(() => {
 if (editorialLandingDescriptor?.kind !== 'care-variant') return null;
 const baseUrl = typeof window !== 'undefined' ? window.location.origin : PUBLIC_SITE_URL;
 return buildJobCareVariantLandingModel({
 jobs,
 locale,
 clusterKey: editorialLandingDescriptor.clusterKey,
 now: new Date().toISOString(),
 localizedSlug: deriveLocalizedJobSlug,
 baseUrl,
 sectionSlug: getJobBoardSectionSlug(locale),
 localePrefix: locale === 'it' ? '' : `/${locale}`,
 });
 }, [editorialLandingDescriptor, jobs, locale]);

 // If we are on a specific job detail route, initialize Firebase Auth immediately.
 // Otherwise useAuth defers auth init until first interaction (for performance),
 // which can leave the detail page in loading state until a click/scroll happens.
 useEffect(() => {
 if (selectedJob && authLoading) eagerAuth();
 }, [selectedJob, authLoading]);

 // Deep-link from the static /lavoro/<slug>/candidatura/ CTA (publisher ads
 // with in-house / forward-email apply): once the detail view renders, bring
 // the apply form into view so the click lands on the form, not the header.
 useEffect(() => {
 if (!selectedJob) return;
 if (!/\/candidatura\/?$/.test(window.location.pathname)) return;
 document.getElementById('candidatura')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
 }, [selectedJob]);

 // sortedJobs re-sorts every loaded job (up to ~12k on the Switzerland-wide
 // aggregator) as one synchronous block; it reads the deferred* personalization
 // scores declared above so this resort yields to a concurrent click instead
 // of blocking it (see comment there, #4302). When the resulting order is the
 // one already rendered, the previous array is returned: its identity keys the
 // search index below, and a new identity for the same order rebuilt that index
 // (and every memo downstream) after each deferred search keystroke (#9583).
 //
 // The sort keys that do not depend on personalization (canton rank, calendar day) depend on `jobs` alone, so they are
 // computed once per list here instead of on every personal-score change:
 // over the ~22k-job live list they cost ~200 ms at 1x CPU, paid again by
 // each tracked search keystroke before this split (#9583).
 const jobSortKeys = useMemo(() => {
 const cantonRank = (job: JobListing) => {
 if (job.addressLocality && isNonTargetSwissCity(job.addressLocality)) {
 return TARGET_CANTONS_ORDERED.length;
 }
 const idx = TARGET_CANTONS_ORDERED.indexOf(job.canton as typeof TARGET_CANTONS_ORDERED[number]);
 return idx >= 0 ? idx : TARGET_CANTONS_ORDERED.length;
 };
 const dayTs = (d: string | undefined) => {
 const t = new Date(d || 0);
 return new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
 };
 return jobs
 // Keep the foreign-location guard visible at the sort boundary: this memo
 // owns the SPA ordering contract, while the shared predicate also applies it
 // before data enters the listing pool used by SSR and the slim index.
 .filter((j) => !isForeignLocation(j.addressLocality || j.location || '') && isListingInventoryJob(j))
 .map(j => ({
 job: j,
 // Sponsored (featured) ads bought the top placement — they outrank every
 // other signal. Inventory is scarce by construction (FEATURED_SLOTS_PER_CANTON
 // caps featured at 6/canton in the projection), so this can't flood the list.
 sp: j.featured ? 1 : 0,
 rank: cantonRank(j),
 day: dayTs(j.crawledAt || j.displayPostingDate),
 qs: j.qualityScore ?? 0,
 }));
 }, [jobs]);
 const sortedJobsRef = useRef<JobListing[] | null>(null);
 const sortedJobs = useMemo(() => {
 const withMeta = jobSortKeys.map(keys => ({
 ...keys,
 personal: personalScoreByJob?.get(keys.job) ?? NO_PERSONAL_SCORE,
 }));
 withMeta.sort((a, b) => {
 const existingOrder = (b.sp - a.sp)
  || (b.personal.score - a.personal.score)
  || (a.rank - b.rank)
  || (b.day - a.day)
  || (b.qs - a.qs);
 if (existingOrder !== 0 || !enableApplicationIntentRanking) return existingOrder;
 return compareApplicationIntentJobKeys(a.job, b.job);
 });
 const next = reuseIfSameOrder(sortedJobsRef.current, withMeta.map(({ job }) => job));
 sortedJobsRef.current = next;
 return next;
 }, [jobSortKeys, personalScoreByJob, enableApplicationIntentRanking]);

 // Pre-built search index: caches normalised haystack per job so
 // queryMatchesJob doesn't recompute expensive string normalisation on every keystroke.
 // The map is stored WITH the (sortedJobs, locale) pair it was built from —
 // the same pair the build effect depends on. Keeping them in one state value
 // makes "which corpus does this index describe?" answerable, which a bare Map
 // cannot be: it is keyed by job OBJECT IDENTITY, so a `jobs` array replaced by
 // one of the SAME LENGTH holding different objects (the detail-enrichment
 // effect below re-creates exactly one job on every job-detail open) leaves a
 // map whose every key is stale while its size still matches. A size
 // comparison reads that as "complete" and hands the fallback tiers a corpus
 // that matches nothing — the 7,16 MB stampede this component is trying to
 // avoid. A locale switch has the same shape from the other side: same array
 // identity, haystacks built for the previous language.
 /**
  * A build seed is already the complete answer for its route. While it applies,
  * no fallback may interpret the deliberately empty client derivation as a
  * corpus miss: doing so downloads and scans pools that cannot affect the UI.
 * Facets deliberately do not disable the seed: they narrow its bounded result
 * set below, matching the build-to-SPA handoff contract.
  */
 const clusterSeedApplies = clusterSeedJobs.length > 0
   && !!clusterSeed
   && deferredSearchQuery.trim() === clusterSeed.q.trim()
   && !companySlugFilter
   && !locationSlugFilter;
 const unseededSearchPipelineEnabled = !clusterSeedApplies;

 const [searchIndex, setSearchIndex] = useState<{
 readonly map: Map<JobListing, string>;
 readonly jobs: ReadonlyArray<JobListing> | null;
 readonly locale: Locale | null;
 readonly ids: ReadonlySet<string>;
 readonly locationTokens: ReadonlySet<string>;
 }>(() => ({ map: new Map(), jobs: null, locale: null, ids: new Set(), locationTokens: new Set() }));

 // Time-sliced, not fixed-count. A 50-job chunk per rAF frame makes the wall
 // clock a function of the FRAME COUNT, not of the work: 14.700 jobs (the
 // aggregate board) is 294 frames ≈ 4,9 s no matter how cheap each job gets —
 // measured as the 2,9 s → 8,1 s gap before
 // /cerca-lavoro-svizzera/ricerca-… could show its first result. Filling a
 // budget instead keeps the same "never block a frame" contract while letting
 // a fast device finish in a few frames (~264 ms of work for 14.700 jobs once
 // matchProfession got its alias index). The clock is read every 16 jobs so
 // the check itself stays off the hot path while keeping the per-frame FLOOR
 // (16) below the fixed 50 it replaces — a device slow enough to make a job
 // cost 10x the measured ~18 µs must still be able to yield sooner than
 // before, not later.
 useEffect(() => {
 const map = new Map<JobListing, string>();
 const ids = new Set<string>();
 const locationTokens = new Set<string>();
 let i = 0;
 let raf = 0;
 let cancelled = false;
 const FRAME_BUDGET_MS = 8;
 const CLOCK_CHECK_MASK = 15;

 function processChunk() {
 const deadline = performance.now() + FRAME_BUDGET_MS;
 while (i < sortedJobs.length) {
 const job = sortedJobs[i];
 const description = job.descriptionByLocale?.[locale] ?? job.description;
 const localizedTitle = sanitizeJobTitle(localizedJobDisplayTitle(job, locale));
 const searchTitle = sanitizeJobTitle(jobSearchTitleText(job));
 // Stemmed + space-padded haystack so query matching tolerates Italian
 // plural/feminine variants (pulizie ↔ pulizia, infermieri ↔ infermiera)
 // while still requiring word-boundary alignment (cas ≠ cassa).
 // Also folds in profession-taxonomy synonyms (it/de/fr/en) so a query
 // like "nurse" or "Pflegefachfrau" surfaces a job titled "Infermiera".
 const synonyms = professionSynonymText(localizedTitle);
 map.set(job, buildStemmedHaystack(`${searchTitle} ${job.company} ${job.location} ${job.contract} ${job.category} ${job.sector || ''} ${cantonSearchTokens(job.canton)} ${description} ${synonyms}`));
 ids.add(job.id);
 addJobSearchLocationTokens(locationTokens, job);
 i++;
 if ((i & CLOCK_CHECK_MASK) === 0 && performance.now() >= deadline) break;
 }
 // Unmount/dep-change between frames: drop the partial map on the floor
 // instead of committing it. The old cleanup set `i = sortedJobs.length`,
 // which made the already-queued frame take the `else` branch and publish a
 // HALF-BUILT index — every query then read zero hits against it.
 if (cancelled) return;
 if (i < sortedJobs.length) {
 raf = requestAnimationFrame(processChunk);
 } else {
 setSearchIndex({ map, jobs: sortedJobs, locale, ids, locationTokens });
 }
 }

 // Scheduled even for an empty corpus: the commit is what publishes the
 // (jobs, locale) pair, and without it `searchIndexPending` would stay true
 // forever on a board that legitimately loaded zero jobs, permanently
 // disabling the very fallbacks that case needs.
 raf = requestAnimationFrame(processChunk);

 return () => {
 cancelled = true;
 if (raf) cancelAnimationFrame(raf);
 };
 }, [sortedJobs, locale]);

 // The locale-wide fallback can contain thousands of jobs. Build its haystack
 // index with the same frame budget as the canton index so the first broaden
 // search never performs 13k string normalizations inside one filter render.
 // Keep both fallback pools in one identity-keyed index: cross-locale results
 // use the same matcher, and object references remain stable after setState.
 const fallbackIndexJobs = useMemo<ReadonlyArray<JobListing>>(() => {
 if (!unseededSearchPipelineEnabled) return [];
 const merged: JobListing[] = [];
 const seen = new Set<JobListing>();
 for (const job of [...unscopedJobs, ...crossLocaleJobs]) {
 if (seen.has(job)) continue;
 seen.add(job);
 merged.push(job);
 }
 return merged;
 }, [unscopedJobs, crossLocaleJobs, unseededSearchPipelineEnabled]);

 const [fallbackSearchIndex, setFallbackSearchIndex] = useState<{
 readonly map: Map<JobListing, string>;
 readonly jobs: ReadonlyArray<JobListing> | null;
 readonly locale: Locale | null;
 readonly locationTokens: ReadonlySet<string>;
 }>(() => ({ map: new Map(), jobs: null, locale: null, locationTokens: new Set() }));

 useEffect(() => {
 const fallbackMap = new Map<JobListing, string>();
 const fallbackLocationTokens = new Set<string>();
 let i = 0;
 let raf = 0;
 let cancelled = false;
 const FRAME_BUDGET_MS = 8;
 const CLOCK_CHECK_MASK = 15;

 function processFallbackChunk() {
 const deadline = performance.now() + FRAME_BUDGET_MS;
 while (i < fallbackIndexJobs.length) {
 const job = fallbackIndexJobs[i];
 fallbackMap.set(job, getBroadenHaystack(job, locale));
 addJobSearchLocationTokens(fallbackLocationTokens, job);
 i++;
 if ((i & CLOCK_CHECK_MASK) === 0 && performance.now() >= deadline) break;
 }
 if (cancelled) return;
 if (i < fallbackIndexJobs.length) {
 raf = requestAnimationFrame(processFallbackChunk);
 } else {
 setFallbackSearchIndex({ map: fallbackMap, jobs: fallbackIndexJobs, locale, locationTokens: fallbackLocationTokens });
 }
 }

 raf = requestAnimationFrame(processFallbackChunk);
 return () => {
 cancelled = true;
 if (raf) cancelAnimationFrame(raf);
 };
 }, [fallbackIndexJobs, locale]);

 const fallbackSearchIndexPending = Boolean(deferredSearchQuery.trim())
 && fallbackIndexJobs.length > 0
 && (fallbackSearchIndex.jobs !== fallbackIndexJobs || fallbackSearchIndex.locale !== locale);

 // Fast query match using pre-built index — avoids re-normalising haystacks.
 // The matcher runs once per job, so cache the normalized/stemmed query tokens
 // by query string instead of rebuilding the same array for every job.
 // One-typo tolerance, only when the query as typed matches nothing in the index.
 const searchCorrection = useMemo(() => {
   if (searchIndex.jobs !== sortedJobs || searchIndex.locale !== locale) return null;
   return findJobSearchCorrection(deferredSearchQuery, searchIndex.map, function* () {
     for (const job of searchIndex.jobs ?? []) {
       const title = sanitizeJobTitle(localizedJobDisplayTitle(job, locale));
       yield `${title} ${professionSynonymText(title)}`;
     }
   });
 }, [deferredSearchQuery, searchIndex, sortedJobs, locale]);
 const indexedQueryTokenCache = useMemo(() => new Map<string, string[]>(), [searchIndex, searchCorrection]);
 const indexedQueryMatch = useCallback(
 (job: JobListing, query: string): boolean => {
 let queryTokens = indexedQueryTokenCache.get(query);
 if (!queryTokens) {
  queryTokens = normalizeSearchText(query).split(' ').filter(Boolean).map((word) => stemSearchToken(searchCorrection?.get(word) ?? word));
  indexedQueryTokenCache.set(query, queryTokens);
 }
 if (queryTokens.length === 0) return true;
 const haystack = searchIndex.map.get(job) ?? '';
 // Stemmed query tokens prefix-match haystack words.
 // Why: 'infermie' (stem 'infermi') must match haystack word 'infermier'
 // — partial typing common in incremental search. Leading-space anchor
 // still enforces word-start alignment; trailing-space dropped so the
 // stem is treated as a prefix, not a closed token.
 return queryTokens.every((token) => haystack.includes(` ${token}`));
 },
 [indexedQueryTokenCache, searchIndex, searchCorrection],
 );

 /**
  * True while a query is active but the incremental search index does not yet
  * cover every loaded job. In that window `indexedQueryMatch` reads an empty
  * haystack for the uncovered jobs, so EVERY tier reports zero matches — the
  * zero is an artefact of the build, not an answer about the corpus.
  *
  * The loading skeleton already held for exactly this reason. The lazy
  * broaden tiers did not, and they read the same provisional zero as "this
  * search found nothing, go fetch more corpus": on
  * /cerca-lavoro-svizzera/ricerca-offerte-lavoro-assistente-psicologo/ the
  * cross-locale tier fired in 4 runs out of 4 and pulled the DE/FR/EN slim
  * indexes — 7,16 MB over the wire, ~50 MB of JSON to parse — which were then
  * discarded, because once the index completed the strict tier had 8 results
  * all along. One flag for all four consumers so they cannot drift apart.
  */
 const searchIndexCurrent = searchIndex.jobs === sortedJobs && searchIndex.locale === locale;
 const searchIndexPending = Boolean(deferredSearchQuery.trim()) && !searchIndexCurrent;

 // Post-auth prompt removed 2026-05-19: PostHog 30-day data showed 88%
 // dismiss rate · 3 open · 0 accepts · 3 silent errors on
 // `post_auth_prompt_search`. Users only click 1 job per session so a
 // "second-job" trigger has no audience either — the job-detail prompt
 // (relaxed gating, max 2/day) carries conversions instead.

 const searchLocationTokens = useMemo<Set<string>>(() => {
 const set = new Set(searchIndexCurrent ? searchIndex.locationTokens : []);
 if (clusterSeedApplies) collectJobSearchLocationTokens(clusterSeedJobs, set);
 for (const token of fallbackSearchIndex.locationTokens) set.add(token);
 return set;
 }, [searchIndex, searchIndexCurrent, fallbackSearchIndex, clusterSeedApplies, clusterSeedJobs]);

 // Helper: apply ALL non-search filters (company, location, category,
 // contract, sector, date, newOnly). Reused by both the strict AND-match
 // path below and the OR-fallback path so the two stay consistent.
 const occupationTerms = useMemo(() => hasActiveSalarySearchIntent(deferredSearchQuery, searchSlugFilter, initialJobSlug) ? deriveJobBoardOccupationTerms(deferredSearchQuery, searchLocationTokens) : [], [deferredSearchQuery, searchLocationTokens, searchSlugFilter, initialJobSlug]);
 // The seed, strict search and every broadening tier share occupational relevance.
 const passingNonSearchFilters = useCallback((job: JobListing, now: number, cutoff: number): boolean => {
 if (!matchesJobOccupation(job, locale, occupationTerms)) return false;
 if (companySlugFilter) {
 const slugCandidates = companyRouteSlugCandidates(job.company, job.companyKey);
 if (!slugCandidates.has(companySlugFilter)) return false;
 }
 if (locationSlugFilter) {
 const jobLocSlug = slugifyLocation(job.addressLocality || job.location || '');
 if (jobLocSlug !== locationSlugFilter) return false;
 }
 if (deferredSelectedCategory !== 'all' && job.category !== deferredSelectedCategory) return false;
 if (deferredSelectedContract !== 'all' && job.contract !== deferredSelectedContract) return false;
 if (deferredSelectedCompany !== 'all' && job.company.toLowerCase() !== deferredSelectedCompany) return false;
 if (deferredSelectedLocation !== 'all' && normalizeLocalityKey(job.addressLocality || '') !== deferredSelectedLocation) return false;
 if (deferredSelectedSector !== 'all' && jobSectorFamily(job.sector) !== jobSectorFamily(deferredSelectedSector)) return false;
 if (!isJobWithinDateRange(job, cutoff)) return false;
 if (deferredShowNewOnly && !isJobNewAt(job, now)) return false;
 // "Salvati" view (#4466): same mechanics as the new-only pill — an
 // AND-filter over the loaded pool keyed on the localStorage saved ids.
 if (deferredShowSavedOnly && !savedJobIds.has(job.id)) return false;
 if (salaryRangeFilter.min !== null) {
 // `?salarioMin=`/`?salarioMax=` are CHF annual figures (see readSalaryRangeFromUrl's
 // docblock above); job.salaryMin/salaryMax are raw numbers with no currency
 // normalization. An EUR-denominated posting's raw figures aren't CHF-comparable —
 // same mismatch the net-estimate widget already excludes via
 // `selectedJob.currency === 'EUR'` (below, ~line 5590). Apply the identical
 // exclusion here rather than silently comparing EUR numbers against a CHF band
 // (review PR #4338, bug I).
 if (job.currency === 'EUR') return false;
 const jobMinRaw = Number(job.salaryMin) || Number(job.baseSalary?.value?.minValue);
 if (!jobMinRaw || !Number.isFinite(jobMinRaw)) return false; // no salary data → can't match a salary-range filter
 const jobMaxRaw = Number(job.salaryMax) || Number(job.baseSalary?.value?.maxValue);
 const jobMax = (jobMaxRaw && Number.isFinite(jobMaxRaw) && jobMaxRaw > jobMinRaw) ? jobMaxRaw : jobMinRaw;
 const rangeMax = salaryRangeFilter.max ?? salaryRangeFilter.min;
 // Overlap test: job's [jobMinRaw, jobMax] must intersect the requested [min, rangeMax] band.
 if (jobMax < salaryRangeFilter.min || jobMinRaw > rangeMax) return false;
 }
 return true;
 }, [companySlugFilter, locationSlugFilter, deferredSelectedCategory, deferredSelectedContract, deferredSelectedCompany, deferredSelectedLocation, deferredSelectedSector, deferredShowNewOnly, deferredShowSavedOnly, savedJobIds, salaryRangeFilter, locale, occupationTerms]);

 // Location vocabulary for the OR-fallback relevance floor. Stemmed tokens of
 // every job location currently in memory (canton-scoped + unscoped pool).
 // Used to discount location words when counting a query's CONTENT tokens —
 // mirrors the build plugin's city-strip before computing minOrScore so the
 // "koch davos" single-content-token city-drop recovery keeps minScore=1.
 //
 // Deliberate divergence from the static plugin (build-plugins/
 // relatedSearchClustersPlugin.ts): the static page discounts ONLY its own
 // target city (`stripCityFromKeyword`), whereas this set spans the WHOLE
 // in-memory corpus vocabulary. A query token equal to a non-page city can
 // therefore drop the SPA floor from 2 to 1 where static would keep 2 — so
 // the SPA can surface MORE recovery results than the static landing, never
 // fewer. This is intentional: the SPA OR-fallback is a "show SOMETHING"
 // safety net, never a canonical/indexed surface, so over-recovery can only
 // help the user and never de-indexes a page. The lockstep guarantee that
 // matters (and is asserted by the cluster guard test) is the boilerplate
 // strip, not the location discount.
 //
 // Collision guard: skip stopwords (RELATED_SEARCH_STOPWORDS) and short stems
 // (<=3 chars, which `stemSearchToken` leaves un-stemmed). Both are the tokens
 // most likely to also be legitimate role-content words; excluding them keeps
 // a short/ambiguous location word from wrongly discounting a real content
 // token and silently lowering the floor. Removing a token from the discount
 // set can only RAISE the floor (stricter) — it never surfaces more off-topic
 // jobs — so the guard is monotone-safe.
 // A canton named in a typed query («elettromeccanico Zurigo») is where the
 // reader wants the job, not one more word of the job. Only on a canton board:
 // the aggregate one has no other canton to broaden to, and slug landings keep
 // the token scoring their static twin was built with.
 const queryPlace = useMemo(
  () => (searchSlugFilter || companySlugFilter
    || (initialFilterCanton || getDefaultCantonForVisit()) === AGGREGATE_CANTON_CODE
    ? null
    : parseQueryPlace(stripSearchQueryBoilerplate(deferredSearchQuery.trim()))),
  [deferredSearchQuery, searchSlugFilter, companySlugFilter, initialFilterCanton],
 );
 // OR-fallback relevance floor, ported from the static cluster plugin
 // (build-plugins/relatedSearchClustersPlugin.ts: `minOrScore`). A query with
 // ≥2 CONTENT tokens (after stripping job-search boilerplate AND location
 // words) requires ≥2 token hits, so a single generic token (e.g. the trailing
 // "switzerland" template suffix) can't pull off-intent jobs into the OR
 // fallback. Single-content-token queries keep a floor of 1 so the legitimate
 // city-drop recovery still works. Keeps the hydrated SPA job set in lockstep
 // with the statically-emitted slug landing.
 const orFallbackMinScore = useMemo<number>(() => {
 const stripped = stripSearchQueryBoilerplate(deferredSearchQuery.trim());
 const contentTokens = (queryPlace?.roleTokens ?? normalizeSearchText(stripped)
 .split(' ')
 .filter(Boolean)
 .map(stemSearchToken))
 .filter((t) => !searchLocationTokens.has(t));
 return contentTokens.length >= 2 ? 2 : 1;
 }, [deferredSearchQuery, searchLocationTokens, queryPlace]);

 // Boilerplate-stripped query that seeds the OR-fallback scoring tiers below.
 // The floor (`orFallbackMinScore`) counts CONTENT tokens — i.e. after
 // `stripSearchQueryBoilerplate` removes the leading job-search prefixes and
 // the trailing nation/template suffixes — so the tokens we *score* against
 // the haystack must come from the SAME stripped query. Scoring the RAW query
 // would let a manually typed boilerplate query ("pizzaiolo salary
 // switzerland", entered in the box rather than via a pre-stripped slug) reach
 // the floor on boilerplate tokens alone (salary+switzerland) with zero real
 // content match. Slug-seeded queries arrive already stripped, so this only
 // changes the manual-search path. Never empty (helper falls back to the
 // original term), so a single-content query still scores its one real token.
 const orFallbackQuery = useMemo<string>(
 () => stripSearchQueryBoilerplate(deferredSearchQuery.trim()),
 [deferredSearchQuery],
 );

 // In-canton OR-fallback: partial token matches ranked by hit count, capped
 // at MAX_FALLBACK_RESULTS. Mirrors the build plugin's two-phase matching at
 // build/relatedSearchClustersPlugin.ts (AND first, then OR-fill up to
 // MAX_JOBS_PER_PAGE) so users landing on a slug URL see the SAME job set the
 // static cluster page would show.
 //
 // Fires whenever the strict AND tier is THIN (< BROADEN_BELOW), not only when
 // it returns zero. The previous gate was `strict.length > 0`: a slug whose AND
 // phase yielded a single job (e.g.
 // /cerca-lavoro-svizzera/ricerca-responsabile-…-cure-infermieristiche-m-f/)
 // stayed stuck at 1 result after hydration while the static HTML showed 30 —
 // the OR-fill never ran. Now it tops up the strict matches with partial-token
 // matches (excluding the strict ids, which `filteredJobs` lists first), so the
 // hydrated page matches the static cluster page instead of collapsing to 1
 // (which also removed the jarring static-30 → hydrated-1 layout shift).
 const orFallbackTokens = useMemo(
  () => normalizeSearchText(orFallbackQuery).split(' ').filter(Boolean).map(stemSearchToken),
  [orFallbackQuery],
 );
 const scoringTokens = queryPlace?.roleTokens ?? orFallbackTokens;
 // Broadened results: the named place first, then the cantons that border it
 // (or border the page's canton).
 const broadenedPlaceBoost = useCallback((job: JobListing): number => {
  if (searchSlugFilter) return 0;
  if (queryPlace?.includes(job)) return CITY_MATCH_BOOST;
  const origins = queryPlace?.cantons ?? [initialFilterCanton || ''];
  return origins.some((origin) => areNeighbouringCantons(origin, job.canton || '')) ? 0.5 : 0;
 }, [searchSlugFilter, queryPlace, initialFilterCanton]);

 type InCantonAccumulator = {
  now: number;
  cutoff: number;
  strict: JobListing[];
  fallback: RankedCandidate<JobListing>[];
  ordered: FeaturedFirstJobAccumulator;
  queryMatches: JobListing[];
  autocomplete: string[];
  autocompleteSeen: Set<string>;
 };
 type InCantonResult = {
  strict: JobListing[];
  fallback: JobListing[];
  ordered: JobListing[];
  queryMatches: JobListing[];
  autocomplete: string[];
 };
 const emptyInCantonResult = useMemo<InCantonResult>(() => ({
  strict: [], fallback: [], ordered: [], queryMatches: [], autocomplete: [],
 }), []);
 const createInCantonAccumulator = useCallback((): InCantonAccumulator => {
  const now = Date.now();
  return {
   now,
   cutoff: deferredSelectedDateRange === 'all' ? 0 : now - DATE_RANGE_MS[deferredSelectedDateRange],
   strict: [],
   fallback: [],
   ordered: createFeaturedFirstJobAccumulator(true),
   queryMatches: [],
   autocomplete: [],
   autocompleteSeen: new Set(),
  };
 }, [deferredSelectedDateRange]);
 const visitInCantonJob = useCallback((accumulator: InCantonAccumulator, job: JobListing, sourceIndex: number) => {
  const query = deferredSearchQuery.trim();
  const queryMatches = !query || indexedQueryMatch(job, query);
  if (query && queryMatches) accumulator.queryMatches.push(job);

  if (accumulator.autocomplete.length < 5) {
   addJobBoardAutocompleteSuggestions(
    accumulator.autocomplete,
    accumulator.autocompleteSeen,
    job,
    query,
    locale,
   );
  }

  if (!passingNonSearchFilters(job, accumulator.now, accumulator.cutoff)) return;
  // In the page's own canton only jobs in the named place count, plus an
  // employer the whole query names (it is excluded from the broadened tiers).
  if (queryPlace && !queryPlace.includes(job) && !queryPlace.namesEmployer(job)) return;
  if (queryMatches) {
   accumulator.strict.push(job);
   addFeaturedFirstJob(accumulator.ordered, job);
   return;
  }
  if (orFallbackTokens.length < 2) return;
  const haystack = searchIndex.map.get(job) ?? '';
  let score = 0;
  for (const token of scoringTokens) {
   if (haystack.includes(` ${token}`)) score++;
  }
  if (score < orFallbackMinScore) return;
  offerBoundedRankedCandidate(accumulator.fallback, { value: job, score, sourceIndex }, MAX_FALLBACK_RESULTS);
 }, [deferredSearchQuery, indexedQueryMatch, locale, passingNonSearchFilters, orFallbackTokens, scoringTokens, queryPlace, searchIndex, orFallbackMinScore]);
 const finishInCantonDerivation = useCallback((accumulator: InCantonAccumulator): InCantonResult => {
  const fallback = deferredSearchQuery.trim()
   && accumulator.strict.length < BROADEN_BELOW
   && orFallbackTokens.length >= 2
   ? rankedCandidateValues(accumulator.fallback)
   : [];
  for (const job of fallback) addFeaturedFirstJob(accumulator.ordered, job);
  return {
   strict: accumulator.strict,
   fallback,
   ordered: finishFeaturedFirstJobs(accumulator.ordered),
   queryMatches: accumulator.queryMatches,
   autocomplete: accumulator.autocomplete.slice(0, 5),
  };
 }, [deferredSearchQuery, orFallbackTokens.length]);
 const inCantonDerivation = useInterruptibleDerivation({
  items: sortedJobs,
  enabled: unseededSearchPipelineEnabled && !searchIndexPending,
  emptyValue: emptyInCantonResult,
  createAccumulator: createInCantonAccumulator,
  visit: visitInCantonJob,
  finish: finishInCantonDerivation,
 });
 const strictFilteredJobs = inCantonDerivation.value.strict;
 const orFallbackInCantonJobs = inCantonDerivation.value.fallback;

 // Cross-canton OR-fallback (Tier 3): only fires when strict AND the in-
 // canton OR-fallback both returned zero. Searches the unscoped locale-wide
 // pool (jobs from BL, ZH, GE, … when the URL pinned us to TI/BS/etc) so
 // pages like `/cerca-lavoro-basilea/ricerca-genitori-liestal/` always
 // surface SOMETHING. Excludes IDs already in the canton-scoped pool so we
 // never double-render a job that the in-canton tiers already discarded by
 // date-range or non-search filter. The locale-wide haystacks are prepared in
 // a frame-budgeted fallback index above, so a date/filter change only scans
 // the already-indexed records and never rebuilds 26k strings in the render.
 type RankedFallbackAccumulator = {
  now: number;
  cutoff: number;
  ranked: RankedCandidate<JobListing>[];
 };
 const createRankedFallbackAccumulator = useCallback((): RankedFallbackAccumulator => {
  const now = Date.now();
  return {
   now,
   cutoff: deferredSelectedDateRange === 'all' ? 0 : now - DATE_RANGE_MS[deferredSelectedDateRange],
   ranked: [],
  };
 }, [deferredSelectedDateRange]);
 const crossCantonCityTokens = useMemo(
  () => orFallbackTokens.filter((token) => searchLocationTokens.has(token)),
  [orFallbackTokens, searchLocationTokens],
 );
 const visitCrossCantonJob = useCallback((accumulator: RankedFallbackAccumulator, job: JobListing, sourceIndex: number) => {
  if (searchIndex.ids.has(job.id)) return;
  if (isForeignLocation(job.addressLocality || job.location || '')) return;
  if (!passingNonSearchFilters(job, accumulator.now, accumulator.cutoff)) return;
  const haystack = fallbackSearchIndex.map.get(job) ?? '';
  let score = 0;
  for (const token of scoringTokens) {
   if (haystack.includes(` ${token}`)) score++;
  }
  if (score < orFallbackMinScore) return;
  score += broadenedPlaceBoost(job);
  if (crossCantonCityTokens.length > 0) {
   const locationHaystack = buildStemmedHaystack(`${job.addressLocality || ''} ${job.location || ''}`);
   if (crossCantonCityTokens.some((token) => locationHaystack.includes(` ${token}`))) {
    score += CITY_MATCH_BOOST;
   }
  }
  offerBoundedRankedCandidate(accumulator.ranked, { value: job, score, sourceIndex }, MAX_FALLBACK_RESULTS);
 }, [searchIndex, passingNonSearchFilters, fallbackSearchIndex, scoringTokens, broadenedPlaceBoost, orFallbackMinScore, crossCantonCityTokens]);
 const finishRankedFallback = useCallback((accumulator: RankedFallbackAccumulator) => {
  const ordered = createFeaturedFirstJobAccumulator(false);
  for (const job of rankedCandidateValues(accumulator.ranked)) addFeaturedFirstJob(ordered, job);
  return finishFeaturedFirstJobs(ordered);
 }, []);
 const inCantonCount = strictFilteredJobs.length + orFallbackInCantonJobs.length;
 const crossCantonDerivation = useInterruptibleDerivation({
  items: unscopedJobs,
  enabled: unseededSearchPipelineEnabled
   && !inCantonDerivation.pending
   && Boolean(deferredSearchQuery.trim())
   && inCantonCount < BROADEN_BELOW
   && unscopedJobs.length > 0
   && !fallbackSearchIndexPending
   && searchIndexCurrent,
  emptyValue: emptyInCantonResult.strict,
  createAccumulator: createRankedFallbackAccumulator,
  visit: visitCrossCantonJob,
  finish: finishRankedFallback,
 });
 const crossCantonFallbackJobs = crossCantonDerivation.value;

 // Tier 4 trigger: lazy-load DE/FR/EN slim indexes when all in-locale tiers
 // returned zero for a non-empty query. Same job ID across locale shards so
 // we dedup against the already-loaded pool (sortedJobs ∪ unscopedJobs) to
 // avoid surfacing jobs the user already saw filtered-out. Fetch is one-shot
 // after it settles; if route/seed navigation cancels it, cleanup re-arms the
 // attempt so leaving the seeded route can retry.
 useEffect(() => {
 if (!unseededSearchPipelineEnabled) return;
 if (crossLocaleFetchAttempted.current) return;
 if (jobsLoading || catalogLoadFailed) return;
 if (inCantonDerivation.pending || crossCantonDerivation.pending) return;
 // The zero below is only an answer once the index covers the corpus.
 if (searchIndexPending) return;
 if (fallbackSearchIndexPending) return;
 const q = deferredSearchQuery.trim();
 if (!q) return;
 if (strictFilteredJobs.length > 0) return;
 if (orFallbackInCantonJobs.length > 0) return;
 if (crossCantonFallbackJobs.length > 0) return;
 // On a canton-scoped search, let the same-locale broaden answer first. It
 // either populates `unscopedJobs` (so Tier 3 can return) or settles empty /
 // failed, in which case Tier 4 remains the correct terminal fallback. The
 // aggregate board and company+search path intentionally skip this gate:
 // neither path owns a same-locale search-broaden fetch.
 const cantonScopedSearch =
   !companySlugFilter
   && (initialFilterCanton || getDefaultCantonForVisit()) !== AGGREGATE_CANTON_CODE;
 const searchBroadenKey = makeSearchBroadenKey(locale, q);
 if (cantonScopedSearch && unscopedJobs.length === 0 && !searchBroadenSettledQueries.has(searchBroadenKey)) return;
 crossLocaleFetchAttempted.current = true;
 setPendingFallbacks((n) => n + 1);
 let cancelled = false;
 let attemptSettled = false;
 const allLocales: ReadonlyArray<Locale> = ['it', 'en', 'de', 'fr'];
 const otherLocales = allLocales.filter((l) => l !== locale);
 (async () => {
 try {
 const responses = await Promise.allSettled(
 otherLocales.map(fetchAllJobs),
 );
 if (cancelled) return;
 const seen = new Set<string>();
 for (const j of unscopedJobs) seen.add(String(j.id || ''));
 for (const j of sortedJobs) seen.add(String(j.id || ''));
 const collected: unknown[] = [];
 for (const r of responses) {
 if (r.status !== 'fulfilled') continue;
 for (const raw of r.value) {
 const id = String((raw as { id?: unknown })?.id ?? '');
 if (!id || seen.has(id)) continue;
 seen.add(id);
 collected.push(raw);
 }
 }
 if (cancelled) return;
 const normalized = await normalizeJobPool(collected);
 if (cancelled) return;
 setCrossLocaleJobs(normalized);
 } catch (err: unknown) {
 reportCaughtError(err, 'jobBoard.loadJobs.crossLocale');
 } finally {
 setPendingFallbacks((n) => n - 1);
 // Mark the terminal fallback settled (batched with setCrossLocaleJobs on the
 // success path, so results + settled flip together — no stale-0 frame).
 if (!cancelled) {
   attemptSettled = true;
   setCrossLocaleSettled(true);
 }
 }
 })();
 return () => {
   cancelled = true;
   if (shouldRearmCancelledFetchAttempt(cancelled, attemptSettled)) crossLocaleFetchAttempted.current = false;
 };
 }, [
 deferredSearchQuery, jobsLoading, locale, unseededSearchPipelineEnabled,
 strictFilteredJobs.length, orFallbackInCantonJobs.length, crossCantonFallbackJobs.length,
 unscopedJobs, sortedJobs, initialFilterCanton, companySlugFilter, searchBroadenSettledQueries,
 // Load-bearing: on a search that is genuinely empty, the tier counts above
 // never change when the index completes, so without this dep the effect
 // would not re-run and the fallback would never fire at all.
 searchIndexPending, fallbackSearchIndexPending,
 inCantonDerivation.pending, crossCantonDerivation.pending, catalogLoadFailed,
 ]);

 // Shared locale-wide pool loader (slim index). Used by BOTH the company-hub
 // broaden and the search-broaden triggers so the fetch/normalize/dedupe path
 // lives in exactly one place (no copy-paste drift). The full jobs-{locale}.json
 // monolith fallback was removed (no longer shipped; listing needs no
 // descriptions). Returns the normalized pool, or null when nothing usable came
 // back; the caller owns the cancelled-guard + setState.
 const loadUnscopedPool = useCallback(async (): Promise<JobListing[] | null> => {
 const jobs = await fetchAllJobs(locale);
 return jobs.length > 0 ? normalizeJobPool(jobs) : null;
 }, [locale]);

 // Company-hub broadening trigger: when a company filter is active and the
 // canton-scoped pool has ZERO openings for that employer (HQ in another
 // canton), lazy-load the locale-wide pool into `unscopedJobs` so the
 // company-broadening tier below can show its Swiss-wide openings instead of
 // the empty-state. One-shot after settlement; cancellation re-arms the attempt.
 useEffect(() => {
 if (companyBroadenFetchAttempted.current) return;
 if (jobsLoading || catalogLoadFailed) return;
 if (inCantonDerivation.pending) return;
 if (!companySlugFilter) return;
 if (deferredSearchQuery.trim()) return; // search active → cross-locale tier owns the pool fetch
 if (strictFilteredJobs.length > 0) return; // employer has in-canton openings
 if (unscopedJobs.length > 0) return; // pool already available
 companyBroadenFetchAttempted.current = true;
 setPendingFallbacks((n) => n + 1);
 let cancelled = false;
 let attemptSettled = false;
 (async () => {
 try {
 const pool = await loadUnscopedPool();
 if (cancelled || !pool) return;
 setUnscopedJobs(pool);
 } catch (err: unknown) {
 reportCaughtError(err, 'jobBoard.loadJobs.companyBroaden');
 } finally {
 setPendingFallbacks((n) => n - 1);
 // Mark the terminal company-broaden fallback settled (batched with
 // setUnscopedJobs on the success path, so results + settled flip together —
 // no stale-0 frame). Mirrors the crossLocaleSettled pattern for Tier 4.
 if (!cancelled) {
   attemptSettled = true;
   setCompanyBroadenSettled(true);
 }
 }
 })();
 return () => {
   cancelled = true;
   if (shouldRearmCancelledFetchAttempt(cancelled, attemptSettled)) companyBroadenFetchAttempted.current = false;
 };
 }, [companySlugFilter, deferredSearchQuery, jobsLoading, strictFilteredJobs.length, unscopedJobs.length, locale, loadUnscopedPool, inCantonDerivation.pending, catalogLoadFailed]);

 // Search-broaden trigger: a canton-scoped SEARCH whose in-canton tiers are
 // thin (< BROADEN_BELOW) needs the locale-wide pool so the city-aware cross-
 // canton tier can fill the page. Distinct from the company trigger (no search)
 // and the cross-locale tier (other locales): this is same-locale, other-canton.
 // Skipped on the aggregate board (already nationwide) and when the pool is
 // already loaded. An attempt is recorded per query; the shared promise keeps
 // rapid query changes from downloading the same locale-wide pool repeatedly.
 // A query that was attempted but is not terminal yet may attach again after
 // A→B→A, so the current query still receives the shared pool result.
 useEffect(() => {
 if (!unseededSearchPipelineEnabled) return;
 if (jobsLoading || catalogLoadFailed) return;
 if (inCantonDerivation.pending) return;
 // The in-canton counts below are provisional until the index is complete.
 if (searchIndexPending) return;
 if (companySlugFilter) return; // company path owns its loader
 const query = deferredSearchQuery.trim();
 if (!query) return;
 if ((initialFilterCanton || getDefaultCantonForVisit()) === AGGREGATE_CANTON_CODE) return;
 if (unscopedJobs.length > 0) return; // pool already available
 // strict + OR-fill tail (the fill excludes strict ids, so no double count).
 const inCantonCount = strictFilteredJobs.length + orFallbackInCantonJobs.length;
 if (inCantonCount >= BROADEN_BELOW) return; // enough in-canton results already
 const queryKey = makeSearchBroadenKey(locale, query);
 const alreadyAttempted = searchBroadenAttemptedQueries.current.has(queryKey);
 if (alreadyAttempted && searchBroadenSettledQueries.has(queryKey)) return;
 if (!alreadyAttempted) {
   searchBroadenAttemptedQueries.current.add(queryKey);
   setPendingFallbacks((n) => n + 1);
 }
 (async () => {
 try {
 const cached = searchBroadenPoolPromiseRef.current;
 const promise = cached?.locale === locale ? cached.promise : loadUnscopedPool();
 searchBroadenPoolPromiseRef.current = { locale, promise };
 const pool = await promise;
 // The pool is query-independent. An observer from an earlier query must still
 // publish it when this is the current locale request, otherwise A→B→A can leave the
 // final A waiter with a terminal marker but no same-locale pool in state.
 const currentRequest = searchBroadenPoolPromiseRef.current;
 if (!pool || currentRequest?.locale !== locale || currentRequest.promise !== promise) return;
 setUnscopedJobs(pool);
 } catch (err: unknown) {
 reportCaughtError(err, 'jobBoard.loadJobs.searchBroaden');
 } finally {
 if (!alreadyAttempted) setPendingFallbacks((n) => n - 1);
 // Mark THIS (locale, query) pair terminal even when the index is empty, failed,
 // or the user changed query while it was in flight. A later pair has its own gate.
 setSearchBroadenSettledQueries((previous) => {
   if (previous.has(queryKey)) return previous;
   const next = new Set(previous);
   next.add(queryKey);
   return next;
 });
 }
 })();
 // `searchIndexPending` is load-bearing, same reason as the cross-locale tier:
 // a genuinely thin search leaves every other dep unchanged when the index
 // completes, so the broaden would never fire without it.
 }, [companySlugFilter, deferredSearchQuery, jobsLoading, initialFilterCanton, strictFilteredJobs.length, orFallbackInCantonJobs.length, unscopedJobs.length, locale, loadUnscopedPool, searchIndexPending, searchBroadenSettledQueries, inCantonDerivation.pending, unseededSearchPipelineEnabled, catalogLoadFailed]);

 // Tier 4: cross-locale OR fallback. Same scoring as Tier 3, run against the
 // lazily-loaded DE/FR/EN pool. Job ID + slug are canonical across locale
 // shards, so the result still routes to the Italian URL via the existing
 // slug field — the only thing that may render in another language is the
 // title when no IT translation exists for that record.
 const visitCrossLocaleJob = useCallback((accumulator: RankedFallbackAccumulator, job: JobListing, sourceIndex: number) => {
  if (isForeignLocation(job.addressLocality || job.location || '')) return;
  if (!passingNonSearchFilters(job, accumulator.now, accumulator.cutoff)) return;
  const haystack = fallbackSearchIndex.map.get(job) ?? '';
  let score = 0;
  for (const token of scoringTokens) {
   if (haystack.includes(` ${token}`)) score++;
  }
  if (score < orFallbackMinScore) return;
  score += broadenedPlaceBoost(job);
  offerBoundedRankedCandidate(accumulator.ranked, { value: job, score, sourceIndex }, MAX_FALLBACK_RESULTS);
 }, [passingNonSearchFilters, fallbackSearchIndex, scoringTokens, broadenedPlaceBoost, orFallbackMinScore]);
 const crossLocaleDerivation = useInterruptibleDerivation({
  items: crossLocaleJobs,
  enabled: unseededSearchPipelineEnabled
   && !inCantonDerivation.pending
   && !crossCantonDerivation.pending
   && Boolean(deferredSearchQuery.trim())
   && strictFilteredJobs.length === 0
   && orFallbackInCantonJobs.length === 0
   && crossCantonFallbackJobs.length === 0
   && crossLocaleJobs.length > 0
   && !fallbackSearchIndexPending,
  emptyValue: emptyInCantonResult.strict,
  createAccumulator: createRankedFallbackAccumulator,
  visit: visitCrossLocaleJob,
  finish: finishRankedFallback,
 });
 const crossLocaleFallbackJobs = crossLocaleDerivation.value;

 // Tier 3.5 — company-hub broadening. Fires when a company filter is active
 // but every in-canton tier (and the search cross-canton tier) returned zero:
 // typically a company-hub URL like
 // /cerca-lavoro-ticino/azienda-grace-la-margna-st-moritz/ whose employer
 // sits in another canton (Grace La Margna → GR). Drops the canton scope and
 // surfaces the employer's openings from the locale-wide `unscopedJobs` pool
 // so the page shows real listings + AdSense instead of the empty-state. No
 // search query required — distinct from the search-driven Tiers 3/4. The
 // company filter itself is still enforced via `passingNonSearchFilters`.
 //
 // Gated to the NO-query case: when the user types a search on a company hub
 // this tier stays out so the search-driven cross-locale Tier 4 can answer
 // the keyword instead of dumping every Swiss-wide opening for the employer
 // (which would ignore the query and mislead the "N positions" banner).
 type OrderedFallbackAccumulator = {
  now: number;
  cutoff: number;
  matches: JobListing[];
 };
 const createOrderedFallbackAccumulator = useCallback((): OrderedFallbackAccumulator => {
  const now = Date.now();
  return {
   now,
   cutoff: deferredSelectedDateRange === 'all' ? 0 : now - DATE_RANGE_MS[deferredSelectedDateRange],
   matches: [],
  };
 }, [deferredSelectedDateRange]);
 const visitCompanyFallbackJob = useCallback((accumulator: OrderedFallbackAccumulator, job: JobListing) => {
  if (searchIndex.ids.has(job.id)) return;
  if (isForeignLocation(job.addressLocality || job.location || '')) return;
  if (!passingNonSearchFilters(job, accumulator.now, accumulator.cutoff)) return;
  accumulator.matches.push(job);
  return accumulator.matches.length < MAX_FALLBACK_RESULTS;
 }, [searchIndex, passingNonSearchFilters]);
 const finishOrderedFallback = useCallback(
  (accumulator: OrderedFallbackAccumulator) => {
   const ordered = createFeaturedFirstJobAccumulator(false);
   for (const job of accumulator.matches) addFeaturedFirstJob(ordered, job);
   return finishFeaturedFirstJobs(ordered);
  },
  [],
 );
 const companyFallbackDerivation = useInterruptibleDerivation({
  items: unscopedJobs,
  enabled: !inCantonDerivation.pending
   && Boolean(companySlugFilter)
   && !deferredSearchQuery.trim()
   && strictFilteredJobs.length === 0
   && orFallbackInCantonJobs.length === 0
   && crossCantonFallbackJobs.length === 0
   && unscopedJobs.length > 0
   && searchIndexCurrent,
  emptyValue: emptyInCantonResult.strict,
  createAccumulator: createOrderedFallbackAccumulator,
  visit: visitCompanyFallbackJob,
  finish: finishOrderedFallback,
 });
 const companyBroadeningFallbackJobs = companyFallbackDerivation.value;

 // Only the thin in-canton + cross-canton case needs a final merge. Its two
 // inputs are bounded by BROADEN_BELOW and MAX_FALLBACK_RESULTS, and the merge
 // runs off-render so featured ranking and ID de-duplication stay atomic.
 const emptyMergedCantonFallback = useMemo<JobListing[]>(() => [], []);
 const mergedCantonFallbackItems = useMemo(() => (
  inCantonCount > 0 && crossCantonFallbackJobs.length > 0
   ? inCantonDerivation.value.ordered.concat(crossCantonFallbackJobs)
   : emptyMergedCantonFallback
 ), [inCantonCount, inCantonDerivation.value.ordered, crossCantonFallbackJobs, emptyMergedCantonFallback]);
 const createMergedCantonFallbackAccumulator = useCallback(
  () => createFeaturedFirstJobAccumulator(true),
  [],
 );
 const visitMergedCantonFallbackJob = useCallback(
  (accumulator: FeaturedFirstJobAccumulator, job: JobListing) => addFeaturedFirstJob(accumulator, job),
  [],
 );
 const finishMergedCantonFallback = useCallback(
  (accumulator: FeaturedFirstJobAccumulator) => finishFeaturedFirstJobs(accumulator),
  [],
 );
 const mergedCantonFallbackDerivation = useInterruptibleDerivation({
  items: mergedCantonFallbackItems,
  enabled: !clusterSeedApplies
   && !inCantonDerivation.pending
   && !crossCantonDerivation.pending
   && inCantonCount > 0
   && crossCantonFallbackJobs.length > 0,
  emptyValue: emptyMergedCantonFallback,
  createAccumulator: createMergedCantonFallbackAccumulator,
  visit: visitMergedCantonFallbackJob,
  finish: finishMergedCantonFallback,
 });
 const resultDerivationPending = inCantonDerivation.pending
  || crossCantonDerivation.pending
  || crossLocaleDerivation.pending
  || companyFallbackDerivation.pending
  || mergedCantonFallbackDerivation.pending;

 // filteredJobs: the tiered search result.
 //   1. strictFilteredJobs (AND across all tokens, in-canton)
 //   2. orFallbackInCantonJobs (partial-token OR, in-canton)
 //   3. crossCantonFallbackJobs (partial-token OR, other cantons, same locale)
 //   3.5 companyBroadeningFallbackJobs (company filter, Swiss-wide, no query)
 //   4. crossLocaleFallbackJobs (partial-token OR, other locale shards)
 // The canton-scoped intent stays primary, but when the in-canton tier returns
 // a thin set (< BROADEN_BELOW) the cross-canton tier is APPENDED rather than
 // replacing it: in-canton matches first, then the city-aware broadened tail,
 // deduped by id. crossCantonFallbackJobs is itself empty once in-canton fills
 // (>= BROADEN_BELOW), so the merge is a no-op on healthy pages.
 const preReturnVisitFilteredJobs = useMemo<JobListing[]>(() => {
 // Tier 0 — the answer the BUILD computed for this exact page. It is not a
 // faster route to the same set: it is a set this board cannot reach, because
 // the emitter matched against job descriptions and the slim index carries
 // none. Recomputing here would silently drop on-intent results the crawler
 // and the first paint both already showed.
 //
 // Scope is deliberately narrow. It holds only while the query is still the
 // page's own (`clusterSeed.q`, derived by the same parseSearchSlugFilter the
 // search box is prefilled with) and no company/location view is active — the
 // moment the visitor types, the normal tiers take over and this never fires
 // again for that keystroke. Facet filters still apply, so picking a canton or
 // a contract narrows the seeded set instead of discarding it.
 if (clusterSeedApplies) {
 // The build seed is capped at 30 records. Keep this exact bounded path
 // synchronous so the static cluster answer is present on the first render.
 const now = Date.now();
 const cutoff = deferredSelectedDateRange === 'all'
  ? 0
  : now - DATE_RANGE_MS[deferredSelectedDateRange];
 return orderFeaturedFirstJobs(
  clusterSeedJobs.filter((job) => passingNonSearchFilters(job, now, cutoff)),
 );
 }
 if (inCantonCount > 0) {
 if (crossCantonDerivation.pending) return emptyMergedCantonFallback;
 if (crossCantonFallbackJobs.length === 0) return inCantonDerivation.value.ordered;
 return mergedCantonFallbackDerivation.value;
 }
 if (crossCantonFallbackJobs.length > 0) return crossCantonFallbackJobs;
 if (companyBroadeningFallbackJobs.length > 0) return companyBroadeningFallbackJobs;
 return crossLocaleFallbackJobs;
 }, [clusterSeedApplies, clusterSeedJobs, deferredSelectedDateRange, passingNonSearchFilters,
 inCantonCount, inCantonDerivation.value.ordered,
 crossCantonDerivation.pending, crossCantonFallbackJobs, companyBroadeningFallbackJobs, crossLocaleFallbackJobs,
 mergedCantonFallbackDerivation.value, emptyMergedCantonFallback]);

 // INP: this corpus can contain the full loaded board. A synchronous filter
 // here runs again for every render (including a card/detail transition), so
 // the interaction pays the whole scan before React can paint. Keep the
 // return-visit result on the same frame-budgeted path as the other board
 // derivations; only publish a complete current-revision result.
 const emptyReturnVisitNewJobs = useMemo<JobListing[]>(() => [], []);
 const createReturnVisitNewJobsAccumulator = useCallback((): JobListing[] => [], []);
 const visitReturnVisitNewJob = useCallback((matches: JobListing[], job: JobListing) => {
  if (isNewSincePreviousVisit(job)) matches.push(job);
 }, [isNewSincePreviousVisit]);
 const finishReturnVisitNewJobs = useCallback((matches: JobListing[]) => matches, []);
 const returnVisitNewJobsDerivation = useInterruptibleDerivation({
  items: preReturnVisitFilteredJobs,
  enabled: enablePersonalization,
  emptyValue: emptyReturnVisitNewJobs,
  createAccumulator: createReturnVisitNewJobsAccumulator,
  visit: visitReturnVisitNewJob,
 finish: finishReturnVisitNewJobs,
 });
 const returnVisitNewJobs = returnVisitNewJobsDerivation.value;
 const returnVisitResultsPending = deferredShowSinceLastVisitOnly && returnVisitNewJobsDerivation.pending;
 const deferredSortMode = useDeferredValue(sortMode);
 const filteredJobs = useMemo(
() => {
 const list = deferredShowSinceLastVisitOnly ? returnVisitNewJobs : preReturnVisitFilteredJobs;
 if (deferredSortMode === 'relevance') return list;
 return orderFeaturedFirstJobs(sortJobList(list, deferredSortMode, (job, sort) => {
  if (sort === 'date') {
   const { postedAt, firstSeenAt } = cachedJobDates(job);
   return postedAt || firstSeenAt;
  }
  // Only CHF figures compare; the others go last.
  return job.currency === 'EUR' ? 0 : ((Number(job.salaryMin) || 0) + (Number(job.salaryMax) || Number(job.salaryMin) || 0)) / 2;
 }));
},
[deferredShowSinceLastVisitOnly, preReturnVisitFilteredJobs, returnVisitNewJobs, deferredSortMode],
 );

 // Count only the pre-return-filter result set, so the action's number and its
 // resulting list always describe the same profession and board filters.
 const returnVisitNewJobsCount = returnVisitNewJobs.length;
 const trackReturnVisitNewJobsImpression = useCallback(() => {
  if (!enablePersonalization || newJobsDismissed || returnVisitNewJobsCount <= 0 || !lastVisitTimestamp) return;
  if (!jobBoardNewJobsImpressionGate(String(lastVisitTimestamp), getJobBoardReturnVisitStorage())) return;
  Analytics.trackSelectContent('new_jobs_banner_shown', `total:${returnVisitNewJobsCount}`);
 }, [enablePersonalization, lastVisitTimestamp, newJobsDismissed, returnVisitNewJobsCount]);

 const toggleReturnVisitNewJobs = useCallback(() => {
  const shouldShowOnlyNewJobs = !showSinceLastVisitOnly;
  setShowSinceLastVisitOnly(shouldShowOnlyNewJobs);
  if (shouldShowOnlyNewJobs) setNewJobsDismissed(false);
  Analytics.trackEvent('return_visit_new_jobs_action', {
   surface: 'job_board',
   action: shouldShowOnlyNewJobs ? 'show_new' : 'show_all',
   result_count: returnVisitNewJobsCount,
  });
  if (shouldShowOnlyNewJobs) {
   Analytics.trackEvent('return_visit_filter_applied', {
    filter: 'since_previous_visit',
    result_count: returnVisitNewJobsCount,
   });
  }
 }, [returnVisitNewJobsCount, showSinceLastVisitOnly]);

 // The loaded result set is authoritative for the root hub's metadata too.
 useEffect(() => {
  if (initialJobSlug || jobsLoading || fullLoadPending || searchIndexPending || resultDerivationPending || returnVisitResultsPending) return;
  updateJobBoardListingMetadata(locale, initialFilterCanton || 'TI', filteredJobs.length);
 }, [locale, initialFilterCanton, initialJobSlug, jobsLoading, fullLoadPending, searchIndexPending, resultDerivationPending, returnVisitResultsPending, filteredJobs.length]);

 // Resolve the hub identity from the same company-route candidates that drive
 // the visible filter. A display-name collision is intentionally not guessed:
 // only one canonical companyKey may be sent to GA4.
 const companyHubEmployerKey = useMemo(() => {
  if (!companySlugFilter) return null;
  const candidateJobs = [...jobs, ...unscopedJobs, ...crossLocaleJobs, ...filteredJobs];
  const matchingKeys = candidateJobs
   .filter((job) => companyRouteSlugCandidates(job.company, job.companyKey).has(companySlugFilter))
   .map((job) => job.companyKey);
  return resolveAnalyticsCompanyHubKey(matchingKeys);
 }, [companySlugFilter, jobs, unscopedJobs, crossLocaleJobs, filteredJobs]);

 const pageViewIdentity = useMemo(() => {
  if (selectedJob) return resolveAnalyticsJobIdentity(selectedJob);
  if (companyHubEmployerKey) return { employerKey: companyHubEmployerKey };
  return null;
 }, [selectedJob, companyHubEmployerKey]);
 const [pageViewNavigationVersion, setPageViewNavigationVersion] = useState(0);
 const historyPushStateRef = useRef<{
  originalPushState: History['pushState'];
  wrappedPushState: History['pushState'];
 } | null>(null);
 const onHistoryNavigationRef = useRef<(() => void) | null>(null);
 const installHistoryPushStateWrapper = useCallback(() => {
  if (typeof window === 'undefined') return;
  const originalPushState = window.history.pushState;
  const wrappedPushState = function(this: History, ...args: Parameters<History['pushState']>) {
   const result = callNativeHistory('pushState', originalPushState, this || window.history, args);
   onHistoryNavigationRef.current?.();
   return result as void;
  } as History['pushState'];
  historyPushStateRef.current = { originalPushState, wrappedPushState };
  window.history.pushState = wrappedPushState;
 }, []);
 useEffect(() => {
  if (typeof window === 'undefined') return;
  const onHistoryNavigation = () => setPageViewNavigationVersion((version) => version + 1);
  onHistoryNavigationRef.current = onHistoryNavigation;
  installHistoryPushStateWrapper();
  window.addEventListener('popstate', onHistoryNavigation);
  window.addEventListener('hashchange', onHistoryNavigation);
  return () => {
   const wrapper = historyPushStateRef.current;
   if (wrapper && window.history.pushState === wrapper.wrappedPushState) {
    window.history.pushState = wrapper.originalPushState;
   }
   historyPushStateRef.current = null;
   onHistoryNavigationRef.current = null;
   window.removeEventListener('popstate', onHistoryNavigation);
   window.removeEventListener('hashchange', onHistoryNavigation);
  };
 }, [installHistoryPushStateWrapper]);
 const pageViewTrackedKey = useRef<string | null>(null);
 const pageViewEmission = useRef<{ path: string; id: string | null } | null>(null);

 // The central route tracker deliberately defers job-detail/company-hub
 // page_views to this point. Read the URL inside the effect: a pushState can
 // happen before React paints the render that caused it, so a render-captured
 // pathname can describe the previous page. The event is still emitted when
 // identity is unavailable; buildPageViewAttributionParams then leaves
 // attribution empty.
 useEffect(() => {
  const wrappedPushState = historyPushStateRef.current?.wrappedPushState;
  if (wrappedPushState && window.history.pushState !== wrappedPushState) {
   installHistoryPushStateWrapper();
  }
  const path = readCurrentPageViewPath();
  if (!path) {
   pageViewTrackedKey.current = null;
   pageViewEmission.current = null;
   return;
  }
  const { pageTemplate } = deriveAnalyticsPageContext(path);
  if (pageTemplate !== 'job_detail' && pageTemplate !== 'jobs_company') {
   // The central tracker owns every other template. Clear the last deferred
   // key so a later visit to the same job URL is a new page view.
   pageViewTrackedKey.current = null;
   pageViewEmission.current = null;
   return;
  }
  const key = `${path}|${pageViewIdentity?.jobSlug || ''}|${pageViewIdentity?.employerKey || ''}`;
  // React.StrictMode re-runs effect setup on the same mount. Mark before the
  // call so that rerun is a technical duplicate, not a second act.
  if (pageViewTrackedKey.current === key) return;
  pageViewTrackedKey.current = key;
  // `undefined` opens a new act; a later identity resolution on the same path
  // passes the stored id explicitly so the retry remains that same act.
  const originalId = pageViewEmission.current?.path === path ? pageViewEmission.current.id : undefined;
  const id = Analytics.trackPageView(path, undefined, pageViewIdentity, originalId);
  pageViewEmission.current = { path, id };
 }, [pageViewIdentity, pageViewNavigationVersion, initialJobSlug, companySlugFilter, locationSlugFilter, searchSlugFilter, editorialLandingDescriptor, locale, installHistoryPushStateWrapper]);

 // A search/company view momentarily shows a non-authoritative `filteredJobs`:
 // either empty while the lazy broaden / cross-locale pools are still being
 // fetched, OR a misleading provisional count from the first-page slim paint
 // before the full shard lands (`fullLoadPending`). Treat both windows as
 // "loading" so the count + banner + cards never flash "1 / 0" before the real
 // results land. The `fullLoadPending` arm is what catches the provisional
 // count on SSG hydration, where the effect-level first-paint skip can miss it
 // (the load effect runs before `searchQuery` syncs from the slug). Covers the
 // in-flight fallback phase (pendingFallbacks) and the first frame after the
 // index load, before the fetch effects have fired (no fallback attempted yet).
 const anyFallbackAttempted =
 searchBroadenAttemptedQueries.current.size > 0
 || companyBroadenFetchAttempted.current
 || crossLocaleFetchAttempted.current;
 const fallbackResultsResolving =
 (Boolean(deferredSearchQuery.trim()) || Boolean(companySlugFilter))
 // ...unless the build already handed us the answer. With the cluster seed
 // applied `filteredJobs` is not provisional — it is the exact set this page
 // was emitted with, complete on the first frame — so holding the skeleton
 // until the shards land would spend the whole win on an animation. Every
 // window below is about waiting for a corpus we no longer need to wait for.
 && (
 fullLoadPending
 || (filteredJobs.length === 0 && (
 pendingFallbacks > 0
 || !anyFallbackAttempted
 // Terminal cross-locale fallback (Tier 4) hasn't fully SETTLED yet. For a
 // 0-result search the in-canton tiers are all empty, so this fetch fires and
 // may still bring results — hold the skeleton across its entire lifecycle
 // (fetch + the heavy ~2s parse/dedup of the en/de/fr indexes), not just until
 // it's attempted, so the count never flashes "0" mid-processing. `settled`
 // flips true batched with the results, after which a still-empty set falls
 // through to the genuine empty-state (so a truly empty query isn't stuck).
 || (Boolean(deferredSearchQuery.trim()) && !crossLocaleSettled)
 // Terminal company-broaden fallback (Tier 3.5) hasn't fully SETTLED yet.
 // For a company-only view (no search) the in-canton tiers are empty, so
 // this fetch fires and may still bring results — hold the skeleton across
 // its entire lifecycle (fetch + parse/dedup of the locale-wide pool), not
 // just until it's attempted, so the count never flashes "0" mid-processing.
 // `settled` flips true batched with the results; a still-empty set then
 // falls through to the genuine empty-state (not stuck). Mirrors the
 // crossLocaleSettled guard for the search path (Tier 4).
 || (Boolean(companySlugFilter) && !deferredSearchQuery.trim() && !companyBroadenSettled)
 // The query-match search index (`searchIndex`) is built incrementally over
 // the loaded jobs via rAF chunks and only committed when complete. Until it
 // describes the CURRENT (jobs, locale) pair, `indexedQueryMatch` returns no
 // hits, so a search reads 0 even when matches exist. Hold the skeleton until
 // then; a still-0 result after that is a genuine empty-state. Same flag now
 // gates the lazy corpus-fetch tiers — see searchIndexPending.
 || searchIndexPending
 // The locale-wide haystack is also committed only after its rAF build. Do not
 // let its provisional empty result trigger the other-locale fetch tier.
 || fallbackSearchIndexPending
 ))
 );
 // A filter already active while the catalog waits (URL, restored state) is
 // expressed intent: release the catalog, or the guard below would hold the
 // results on the skeleton until an interaction that may never come.
 const filterAwaitsCatalog = fullLoadPending && (activeFilterCount > 0 || salaryRangeFilter.min !== null);
 useEffect(() => {
  if (filterAwaitsCatalog) noteJobBoardInteraction();
 }, [filterAwaitsCatalog, noteJobBoardInteraction]);
 // Curated employer brand (EOC, …) by canonical slug, null for the other
 // companies. Its copy loads on demand: until then the results stay resolving,
 // so the static snapshot is not released under a hero still to come.
 const { brand: employerBrand, pending: employerBrandPending } = useEmployerBrand(companySlugFilter);
 const resultsResolving = (
  (jobsLoading
   || resultDerivationPending
   || fallbackResultsResolving
   || filterAwaitsCatalog)
   && !clusterSeedApplies
   && !catalogLoadFailed
 ) || returnVisitResultsPending || employerBrandPending
 // Asked for before the catalog landed: the first page would give the count,
 // the map and the menus of 50 jobs.
 || (snapshotReleased && fullLoadPending && !catalogLoadFailed);
 const initialContentReadyRef = useRef(false);
 useLayoutEffect(() => {
  // Readiness is a notification. The listing snapshot changes ownership only
  // through onBoardRequested or a dedicated control in App.
  if (!onInitialContentReady
    || initialContentReadyRef.current
    || (deferJobBoardCatalogUntilInteraction && !jobBoardInteractionObserved)
    || jobsLoading
    || fullLoadPending
    || jobs.length === 0
    || resultsResolving) return;
  initialContentReadyRef.current = true;
  onInitialContentReady();
 }, [deferJobBoardCatalogUntilInteraction, fullLoadPending, jobBoardInteractionObserved, jobs.length, jobsLoading, onInitialContentReady, resultsResolving]);

 // The canonical unfiltered TI/aggregate listing has a deterministic first
 // viewport: its static fallback emits the shared latest-jobs limit. Reserve
 // that same footprint while the asset is pending so the cards and in-feed ad
 // slots do not arrive into an empty rail. Once the first response settles,
 // use the known count so a short/empty result does not get a full-page reserve
 // and then collapse.
 // Filtered, editorial, and other canton views keep their existing loader
 // footprint because their first response is not the canonical first page.
 const isUnfilteredListing = activeFilterCount === 0
  && salaryRangeFilter.min === null
  && !searchSlugFilter
  && !companySlugFilter
  && !locationSlugFilter
  && !editorialLandingDescriptor
  && !clusterSeedApplies;
 const isCanonicalFirstPageListing = isUnfilteredListing
 && (initialFilterCanton === null
  || initialFilterCanton === 'TI'
  || initialFilterCanton === AGGREGATE_CANTON_CODE);
 const firstPageCardCount = isCanonicalFirstPageListing ? TI_HUB_LATEST_JOBS_LIMIT : pageSize;
 // Mobile load-more accumulates jobs instead of paginating. The canonical
 // static handoff starts with the same card count as its external snapshot.
 const [mobileJobLimit, setMobileJobLimit] = useState(firstPageCardCount);
 const loadingCardCount = isUnfilteredListing
  ? isCanonicalFirstPageListing && jobsLoading && filteredJobs.length === 0
   ? firstPageCardCount
   : Math.min(firstPageCardCount, filteredJobs.length)
  : 6;

 // True when the result set is the in-canton OR-fallback (Tier 2). Keeps
 // the existing "No exact match for «…»" banner triggered.
 const isUsingSearchFallback = useMemo(() => {
 return Boolean(deferredSearchQuery.trim())
 && strictFilteredJobs.length === 0
 && orFallbackInCantonJobs.length > 0
 && crossCantonFallbackJobs.length === 0; // broadened → the broaden banner owns the message
 }, [deferredSearchQuery, strictFilteredJobs.length, orFallbackInCantonJobs.length, crossCantonFallbackJobs.length]);

 // True when SOME in-canton results exist but were thin (< BROADEN_BELOW) and
 // the city-aware cross-canton tier was appended. Distinct from the pure
 // cross-canton banner (which asserts ZERO in-canton offers) — here we DO have
 // a few local matches, so the copy says the search was *extended*.
 const isBroadenedSearch = useMemo(() => {
 return Boolean(deferredSearchQuery.trim())
 && (strictFilteredJobs.length > 0 || orFallbackInCantonJobs.length > 0)
 && crossCantonFallbackJobs.length > 0;
 }, [deferredSearchQuery, strictFilteredJobs.length, orFallbackInCantonJobs.length, crossCantonFallbackJobs.length]);

 // True when the result set is the cross-canton fallback (Tier 3). Drives
 // a distinct banner so users understand they're seeing jobs from outside
 // the canton they navigated into.
 const isCrossCantonFallback = useMemo(() => {
 return Boolean(deferredSearchQuery.trim())
 && strictFilteredJobs.length === 0
 && orFallbackInCantonJobs.length === 0
 && crossCantonFallbackJobs.length > 0;
 }, [deferredSearchQuery, strictFilteredJobs.length, orFallbackInCantonJobs.length, crossCantonFallbackJobs.length]);

 // True when the result set is the cross-locale fallback (Tier 4). Banner
 // signals that the displayed titles may not be in the current UI locale.
 const isCrossLocaleFallback = useMemo(() => {
 return Boolean(deferredSearchQuery.trim())
 && strictFilteredJobs.length === 0
 && orFallbackInCantonJobs.length === 0
 && crossCantonFallbackJobs.length === 0
 && crossLocaleFallbackJobs.length > 0;
 }, [deferredSearchQuery, strictFilteredJobs.length, orFallbackInCantonJobs.length, crossCantonFallbackJobs.length, crossLocaleFallbackJobs.length]);

 // True when the result set is the company-hub broadening tier (Tier 3.5):
 // a company-filtered page whose employer has no in-canton openings, now
 // showing its Swiss-wide listings. Drives a banner so the user understands
 // the scope was widened beyond the canton in the URL.
 const isBroadenedCompanyScope = useMemo(() => {
 return Boolean(companySlugFilter)
 && strictFilteredJobs.length === 0
 && orFallbackInCantonJobs.length === 0
 && crossCantonFallbackJobs.length === 0
 && companyBroadeningFallbackJobs.length > 0;
 }, [companySlugFilter, strictFilteredJobs.length, orFallbackInCantonJobs.length, crossCantonFallbackJobs.length, companyBroadeningFallbackJobs.length]);

 // All jobs for this employer, ignoring the secondary filters (search,
 // category, contract…). The curated hub shows an unfiltered count so the
 // page remains useful even when the user narrows the list afterwards.
 const employerBrandJobs = useMemo(() => {
 if (!employerBrand || !companySlugFilter) return [] as typeof sortedJobs;
 return sortedJobs.filter((job) => {
 const slugCandidates = companyRouteSlugCandidates(job.company, job.companyKey);
 return slugCandidates.has(companySlugFilter);
 });
 }, [employerBrand, companySlugFilter, sortedJobs]);

 // Resolve one canonical job for the follow CTA. The filter can be temporarily
 // empty while the company-wide fallback is loading, so search the authoritative
 // pools in the same order as the visible company result instead of guessing a
 // company key from the URL.
 const companyFollowJob = useMemo(() => {
 if (!companySlugFilter) return null;
 const pools = [filteredJobs, employerBrandJobs, sortedJobs];
 for (const pool of pools) {
 const match = pool.find((job) => companyRouteSlugCandidates(job.company, job.companyKey).has(companySlugFilter));
 if (match) return match;
 }
 return null;
 }, [companySlugFilter, employerBrandJobs, filteredJobs, sortedJobs]);

 // Resolve the display name of the company when a company slug filter is active.
 // Curated hubs know the legal display name before jobs arrive; non-curated hubs
 // use the same job that supplies the canonical follow key.
 const companyDisplayName = useMemo(() => {
 if (!companySlugFilter) return null;
 return companyFollowJob?.company ?? EMPLOYER_BRAND_NAMES.get(companySlugFilter) ?? null;
 }, [companyFollowJob, companySlugFilter]);

 // Resolve the display name of the location when a location slug filter is active
 const locationDisplayName = useMemo(() => {
 if (!locationSlugFilter) return null;
 const firstMatch = filteredJobs[0];
 return firstMatch?.addressLocality || firstMatch?.location || null;
 }, [locationSlugFilter, filteredJobs]);

 const relatedSearchSuggestions = useMemo(() => {
 const baseQuery = deferredSearchQuery.trim();
 if (!baseQuery) return [];
 const matching = clusterSeedApplies ? clusterSeedJobs : inCantonDerivation.value.queryMatches;
 if (matching.length === 0) return [];

 const seen = new Set<string>();
 const normBase = normalizeSearchText(baseQuery);
 const out: string[] = [];
 const add = (term: string) => {
 const clean = String(term || '').replace(/\s+/g, ' ').trim();
 if (!isValidRelatedSearchTerm(clean)) return;
 const key = normalizeSearchText(clean);
 if (!key || key === normBase || seen.has(key)) return;
 // Validate candidate against the already-filtered matches instead of all jobs (O(n) vs O(n²))
 if (!clusterSeedApplies && !matching.some((job) => indexedQueryMatch(job, clean))) return;
 seen.add(key);
 out.push(clean);
 };

 for (const job of matching.slice(0, 40)) {
 const title = sanitizeJobTitle(job.titleByLocale?.[locale] ?? job.title).split(/[-–—|•·]/)[0]?.trim() || '';
 const company = String(job.company || '').trim();
 const location = String(job.location || '').trim();
 if (company && location) add(`${company} ${location}`);
 if (title && location) add(`${title} ${location}`);
 if (company) add(company);
 if (title) add(title);
 if (out.length >= 5) break;
 }

 return out.slice(0, 5);
 }, [deferredSearchQuery, clusterSeedApplies, clusterSeedJobs, inCantonDerivation.value.queryMatches, locale, indexedQueryMatch]);

 // Autocomplete suggestions as user types in job search
 const clusterSeedAutocompleteSuggestions = useMemo(
  () => clusterSeedApplies
   ? deriveJobBoardAutocompleteSuggestions(clusterSeedJobs, deferredSearchQuery, locale)
   : [],
  [clusterSeedApplies, clusterSeedJobs, deferredSearchQuery, locale],
 );
 const autocompleteSuggestions = clusterSeedApplies
  ? clusterSeedAutocompleteSuggestions
  : inCantonDerivation.value.autocomplete;

 // Smart 0-results (issue #4301): candidate pool of real job titles/
 // locations for fuzzy "did you mean" suggestions when the query matches
 // nothing (autocompleteSuggestions above only catches startsWith matches,
 // so a typo or an unrelated-but-close term surfaces nothing there).
 const zeroResultCandidatePool = useMemo(() => {
 const seen = new Set<string>();
 const out: string[] = [];
 for (const job of sortedJobs) {
 const title = sanitizeJobTitle(job.titleByLocale?.[locale] ?? job.title).split(/[-–—|•·]/)[0]?.trim() || '';
 const location = String(job.location || '').trim();
 for (const candidate of [title, location]) {
 if (!candidate) continue;
 const key = candidate.toLowerCase();
 if (seen.has(key)) continue;
 seen.add(key);
 out.push(candidate);
 }
 if (out.length >= 300) break;
 }
 return out;
 }, [sortedJobs, locale]);

 const zeroResultSuggestions = useMemo(() => {
 const q = deferredSearchQuery.trim();
 if (filteredJobs.length !== 0 || q.length < 2) return [];
 return suggestSimilarTerms(q, zeroResultCandidatePool, 5);
 }, [filteredJobs.length, deferredSearchQuery, zeroResultCandidatePool]);

 const editorialLandingSections = useMemo(() => {
 // Build slug→job index for O(1) lookups (Vercel rule 7.13)
 const slugIndex = new Map<string, JobListing>();
 for (const job of jobs) {
 if (job.slug) slugIndex.set(job.slug, job);
 if (job.slugByLocale) {
 for (const s of Object.values(job.slugByLocale) as (string | undefined)[]) {
 if (s) slugIndex.set(s, job);
 }
 }
 if (job.previousSlugs) {
 for (const s of job.previousSlugs) {
 if (s) slugIndex.set(s, job);
 }
 }
 if (job.previousSlugsByLocale) {
 for (const arr of Object.values(job.previousSlugsByLocale) as string[][]) {
 if (Array.isArray(arr)) for (const s of arr) {
 if (s) slugIndex.set(s, job);
 }
 }
 }
 // Index derived locale slugs (covers fallback generation in matchesRouteSlug)
 for (const loc of (['it', 'en', 'de', 'fr'] as const)) {
 const derived = deriveLocalizedJobSlug(job, loc);
 if (derived) slugIndex.set(derived, job);
 }
 }

 const resolveJobFromHref = (href: string): JobListing | null => {
 const slug = href.split('/').filter(Boolean).pop() || '';
 return slugIndex.get(slug) || null;
 };

 if (editorialOfficialGazetteLanding) {
 return [
 {
 id: 'official-competitions',
 label: editorialOfficialGazetteLanding.feed.label,
 jobs: editorialOfficialGazetteLanding.feed.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'latest-public',
 label: editorialOfficialGazetteLanding.latestLabel,
 jobs: editorialOfficialGazetteLanding.latestJobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }

 if (editorialJobTodayLanding) {
 return [
 {
 id: 'last-24-hours',
 label: editorialJobTodayLanding.sections.last24Hours.label,
 jobs: editorialJobTodayLanding.sections.last24Hours.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'last-3-days',
 label: editorialJobTodayLanding.sections.last3Days.label,
 jobs: editorialJobTodayLanding.sections.last3Days.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'part-time',
 label: editorialJobTodayLanding.sections.partTime.label,
 jobs: editorialJobTodayLanding.sections.partTime.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }

 if (editorialLocationLanding) {
 return [
 {
 id: 'local-feed',
 label: editorialLocationLanding.feed.label,
 jobs: editorialLocationLanding.feed.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'latest-local',
 label: editorialLocationLanding.latestLabel,
 jobs: editorialLocationLanding.latestJobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }

 if (editorialLocationTypeLanding) {
 return [
 {
 id: 'local-type-feed',
 label: editorialLocationTypeLanding.feed.label,
 jobs: editorialLocationTypeLanding.feed.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'latest-local-type',
 label: editorialLocationTypeLanding.latestLabel,
 jobs: editorialLocationTypeLanding.latestJobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }

 if (editorialLocationSectorLanding) {
 return [
 {
 id: 'local-sector-feed',
 label: editorialLocationSectorLanding.feed.label,
 jobs: editorialLocationSectorLanding.feed.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'latest-local-sector',
 label: editorialLocationSectorLanding.latestLabel,
 jobs: editorialLocationSectorLanding.latestJobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }

 if (editorialNursesHubLanding) {
 return [
 {
 id: 'nurses-feed',
 label: editorialNursesHubLanding.feed.label,
 jobs: editorialNursesHubLanding.feed.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'nurses-latest',
 label: editorialNursesHubLanding.latestLabel,
 jobs: editorialNursesHubLanding.latestJobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }

 if (editorialSectorRegionLanding) {
 return [
 {
 id: 'sector-region-feed',
 label: editorialSectorRegionLanding.feed.label,
 jobs: editorialSectorRegionLanding.feed.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'sector-region-latest',
 label: editorialSectorRegionLanding.latestLabel,
 jobs: editorialSectorRegionLanding.latestJobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }

 if (editorialPartTimeLanding) {
 return [
 {
 id: 'part-time-feed',
 label: editorialPartTimeLanding.feed.label,
 jobs: editorialPartTimeLanding.feed.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'part-time-latest',
 label: editorialPartTimeLanding.latestLabel,
 jobs: editorialPartTimeLanding.latestJobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }

 if (editorialCareVariantLanding) {
 return [
 {
 id: 'care-variant-feed',
 label: editorialCareVariantLanding.feed.label,
 jobs: editorialCareVariantLanding.feed.jobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 {
 id: 'care-variant-latest',
 label: editorialCareVariantLanding.latestLabel,
 jobs: editorialCareVariantLanding.latestJobs.map((item) => resolveJobFromHref(item.href)).filter(Boolean) as JobListing[],
 },
 ];
 }
 return [];
 }, [editorialOfficialGazetteLanding, editorialJobTodayLanding, editorialLocationLanding, editorialLocationTypeLanding, editorialLocationSectorLanding, editorialSectorRegionLanding, editorialNursesHubLanding, editorialPartTimeLanding, editorialCareVariantLanding, jobs]);

 useEffect(() => {
 setAdRefreshKey((k) => k + 1);
 if (skipPageReset.current) { skipPageReset.current = false; return; }
 setPage(1);
 setMobileJobLimit(firstPageCardCount);
 syncQueryParamsToUrl({ page: null });
 }, [deferredSearchQuery, firstPageCardCount, selectedCategory, selectedContract, selectedCompany, selectedDateRange, showNewOnly, showSinceLastVisitOnly, showSavedOnly]);

 // Put back a list that a page load took away: first its filters and query,
 // then, once they hold, its page and scroll position. Declared after the effect
 // above, so the page set here is not reset to 1.
 useEffect(() => {
  const saved = pendingListReturnRef.current;
  if (!saved || !authResolved || isJobDetailView || jobsLoading || employerBrandPending
   || (snapshotReleased && fullLoadPending)) return;
  if (selectedCategory !== saved.category || selectedContract !== saved.contract || selectedCompany !== saved.company
   || selectedDateRange !== saved.dateRange || selectedLocation !== saved.location || selectedSector !== saved.sector
   || showNewOnly !== saved.newOnly || showSinceLastVisitOnly !== saved.sinceLastVisitOnly || showSavedOnly !== saved.savedOnly
   || deferredSearchQuery.trim() !== saved.query) {
   setSelectedCategory(saved.category as JobCategory | 'all');
   setSelectedContract(saved.contract as ContractType | 'all');
   setSelectedCompany(saved.company);
   setSelectedDateRange(saved.dateRange as DateRange);
   setSelectedLocation(saved.location);
   setSelectedSector(saved.sector);
   setShowNewOnly(saved.newOnly);
   setShowSinceLastVisitOnly(saved.sinceLastVisitOnly);
   setShowSavedOnly(saved.savedOnly);
   applySearchQuery(saved.query);
   return;
  }
  pendingListReturnRef.current = null;
  markJobListReturnApplied(saved);
  setPage(saved.page);
  setMobileJobLimit(saved.mobileJobLimit);
  syncQueryParamsToUrl({ page: saved.page > 1 ? String(saved.page) : null });
  restoreScrollPosition(saved.scrollY);
 }, [authResolved, isJobDetailView, jobsLoading, employerBrandPending, snapshotReleased, fullLoadPending, initialJobSlug, selectedCategory, selectedContract, selectedCompany, selectedDateRange, selectedLocation, selectedSector, showNewOnly, showSinceLastVisitOnly, showSavedOnly, deferredSearchQuery, applySearchQuery]);

 // The snapshot is the first unfiltered page in date order. Searches, filters,
 // sort, pagination and a saved position need the live board.
 useEffect(() => {
  if (deferredSearchQuery.trim()
   || activeFilterCount > 0
   || salaryRangeFilter.min !== null
   || sortMode !== 'relevance'
   || page > 1
   || pendingListReturnRef.current) {
   onBoardRequested?.();
  }
 }, [deferredSearchQuery, activeFilterCount, salaryRangeFilter.min, sortMode, page, onBoardRequested]);

 // Sync search query to URL (?q=) and track in GA4
 useEffect(() => {
 if (!deferredSearchQuery.trim()) {
 syncQueryParamsToUrl({ q: null });
 return;
 }
 // Only sync if query didn't come from a slug route (avoid overwriting /ricerca-X URLs)
 if (!searchSlugFilter) {
 syncQueryParamsToUrl({ q: deferredSearchQuery.trim() });
 }
 if (searchIndexPending || resultDerivationPending) return;
 Analytics.trackSearch(deferredSearchQuery.trim(), { resultsCount: filteredJobs.length, searchSource: 'job-board' });
 }, [deferredSearchQuery, searchSlugFilter, searchIndexPending, resultDerivationPending, filteredJobs.length]);

 // A free-text URL such as `?q=nurse` starts from the static landing HTML,
 // whose title contains the all-board count. Once the authoritative filtered
 // set is ready, expose the count that actually answers the query in the
 // document title as well. Keep the original title so clearing the query or
 // leaving the search view restores the build-time listing metadata.
 const activeSearchHeadingQuery = searchHeadingQuery || deferredSearchQuery.trim();
 const originalListingTitleRef = useRef<string | null>(null);
 useEffect(() => {
  const isListingSearch = Boolean(activeSearchHeadingQuery)
   && !selectedJob
   && !companySlugFilter
   && !locationSlugFilter
   && !editorialLandingDescriptor;
  if (!isListingSearch) {
   if (!activeSearchHeadingQuery && originalListingTitleRef.current !== null) {
    document.title = originalListingTitleRef.current;
    originalListingTitleRef.current = null;
   }
   return;
  }
  if (originalListingTitleRef.current === null) originalListingTitleRef.current = document.title;
  const baseTitle = t('jobBoard.searchPageTitle', { query: activeSearchHeadingQuery });
  document.title = resultsResolving
   ? baseTitle
   : `${baseTitle} — ${t('jobBoard.resultsCount', { count: String(filteredJobs.length) })}`;
 }, [activeSearchHeadingQuery, selectedJob, companySlugFilter, locationSlugFilter, editorialLandingDescriptor, resultsResolving, filteredJobs.length, t]);

 const recommendationJobs = useMemo(
 () => selectRecommendationJobs(filteredJobs, trendingJobs, enablePersonalization),
 [filteredJobs, trendingJobs, enablePersonalization],
 );

 // The same ad from several agencies takes one card.
 const listing = useMemo(() => groupIdenticalListings(filteredJobs), [filteredJobs]);
 const listedJobs = listing.jobs;
 const totalPages = Math.max(1, Math.ceil(listedJobs.length / pageSize));
 const currentPage = Math.min(page, totalPages);

 const pagedJobs = useMemo(() => {
 const start = (currentPage - 1) * pageSize;
 return listedJobs.slice(start, start + pageSize);
 }, [listedJobs, currentPage]);

 // Mobile: accumulate jobs via load-more; Desktop: use pagedJobs
 const mobileJobs = useMemo(() => listedJobs.slice(0, mobileJobLimit), [listedJobs, mobileJobLimit]);
 const displayJobs = isMobile ? mobileJobs : pagedJobs;
 const hasMoreMobileJobs = isMobile && mobileJobLimit < listedJobs.length;

 const loadMoreMobile = useCallback(() => {
 setMobileJobLimit((prev) => prev + 10);
 setAdRefreshKey((k) => k + 1);
 }, []);

 // Infinite scroll sentinel for mobile
 const jobSentinelRef = useRef<HTMLDivElement>(null);
 useEffect(() => {
 if (!isMobile || !hasMoreMobileJobs) return;
 const el = jobSentinelRef.current;
 if (!el) return;
 const io = new IntersectionObserver(
 ([entry]) => { if (entry.isIntersecting) loadMoreMobile(); },
 { rootMargin: '200px' },
 );
 io.observe(el);
 return () => io.disconnect();
 // employerBrandPending: its skeleton unmounts the sentinel.
 }, [isMobile, hasMoreMobileJobs, loadMoreMobile, employerBrandPending]);

 // INP: computeSimilarJobs re-scores + sorts the full loaded pool (up to
 // ~12k on the Switzerland-wide aggregator) every time a job card is opened.
 // selectedJob updates synchronously as part of the click's route change, so
 // without deferring, this recompute lands in the SAME commit as the click's
 // paint and blocks the detail view from appearing (field p75 INP regression
 // on /cerca-lavoro-svizzera/, #4675 — persisted after #4324's personalization
 // defer). Deferring selectedJob here schedules the recompute at low
 // priority so it yields to the click's own paint first, same technique as
 // the deferred* personalization inputs above (#4302).
 const deferredSelectedJobForRelated = useDeferredValue(selectedJob);
 const relatedJobs = useMemo(() => {
 if (!deferredSelectedJobForRelated) return [];
 return computeSimilarJobs(deferredSelectedJobForRelated, sortedJobs);
 }, [deferredSelectedJobForRelated, sortedJobs]);

 // Expired/orphan/bridge cascade: fetch expired-jobs.json only when needed.
 // When build-time seeded data exists (window.__EXPIRED_JOB_DATA__), pass the slug
 // eagerly — even while jobs.json is still loading — so the hook can return the
 // seeded data synchronously and we render JobExpiredView instead of a spinner.
 const seeded = useMemo(() => hasSeededExpiredData() && onSeededDocument(), [seedPathname]);
 const notFoundSlug = initialJobSlug && !companySlugFilter && !locationSlugFilter && !searchSlugFilter && !bridgeTargetSlug
 && (seeded || (!jobsLoading && !selectedJob))
 ? initialJobSlug
 : undefined;
 const { expiredJob, loading: expiredJobLoading } = useExpiredJob(notFoundSlug);

 // Related jobs for the expired view: active, same trade/place/employer.
 const relatedJobsForNotFound = useMemo(
  () => (expiredJob ? computeExpiredSimilarJobs(expiredJob, sortedJobs, locale) : []),
  [expiredJob, sortedJobs, locale],
 );

 // The related-article section is below the fold and is absent from the gated
 // detail. Do not pay for its 2 MB metadata chunk (or article registry) until
 // an authorized reader approaches it. Crawlers keep the eager path so their
 // hydrated links remain available alongside the complete static HTML.
 const [blogMetaReady, setBlogMetaReady] = useState(false);
 const [blogArticles, setBlogArticles] = useState<Article[]>([]);
 const relatedArticleMetadataRef = useRef<HTMLDivElement>(null);
 const [relatedArticleMetadataRequestedFor, setRelatedArticleMetadataRequestedFor] = useState<string | null>(null);
 useEffect(() => {
 if (!selectedJob || !hasAccess || blogMetaReady) return;
 const jobId = selectedJob.id;
 if (isCrawlerVisitor || typeof IntersectionObserver === 'undefined') {
  setRelatedArticleMetadataRequestedFor(jobId);
  return;
 }
 const target = relatedArticleMetadataRef.current;
 if (!target) return;
 const observer = new IntersectionObserver(([entry]) => {
  if (!entry?.isIntersecting) return;
  setRelatedArticleMetadataRequestedFor(jobId);
  observer.disconnect();
 }, { rootMargin: '900px 0px' });
 observer.observe(target);
 return () => observer.disconnect();
 }, [selectedJob?.id, hasAccess, blogMetaReady, isCrawlerVisitor]);
 useEffect(() => {
 if (!selectedJob || !hasAccess || blogMetaReady
  || relatedArticleMetadataRequestedFor !== selectedJob.id) return;
 let cancelled = false;
 void Promise.all([
 loadBlogMeta(),
 preloadBlogData().catch(() => {}),
 // #4176: resilientImport so a transient CDN deploy-window failure on the
 // non-hashed blog-articles-data.js chunk self-heals instead of surfacing.
 resilientImport(() => import('@/data/blog-articles-data'), m => Array.isArray(m.ARTICLES)).then(m => m.ARTICLES),
 ]).then(([, , data]) => {
  if (cancelled) return;
 setBlogArticles(data);
 setBlogMetaReady(true);
 }).catch(() => {});
 return () => { cancelled = true; };
 }, [selectedJob?.id, hasAccess, blogMetaReady, relatedArticleMetadataRequestedFor]);

 const relatedArticles = useMemo(() => {
 if (!selectedJob || !blogMetaReady || blogArticles.length === 0) return [];
 return getRelatedArticlesForJob(selectedJob, blogArticles, locale, t);
 }, [selectedJob, blogMetaReady, blogArticles, locale, t, translationRevision]);

 const detailDescription = useMemo(() => {
 if (!selectedJob) return '';
 return selectedJob.descriptionByLocale?.[locale] ?? selectedJob.description ?? '';
 }, [selectedJob, locale]);

 const detailParagraphs = useMemo(() => {
 if (!detailDescription) return [];
 return normalizeParagraphs(detailDescription);
 }, [detailDescription]);

 const selectedJobTitle = selectedJob ? sanitizeJobTitle(localizedJobDisplayTitle(selectedJob, locale)) : '';

 useEffect(() => {
 // Archived job slugs can share a search/location prefix. Preserve their
 // static schema, but do not let a stale seed protect the next listing route.
 if (isSeededExpiredDetail) return;
 if (!selectedJob) {
  const isListing = !initialJobSlug || searchSlugFilter || companySlugFilter || locationSlugFilter || editorialLandingDescriptor;
  if (!isListing) return; // Preserve a detail's static schema while its data loads.
  // A slim detail can preserve the static schema until its description loads.
  // Navigating away before that fetch completes must still remove the schema.
  document.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
   const containsPosting = (value: unknown): boolean => Boolean(value && typeof value === 'object'
    && ((value as Record<string, unknown>)['@type'] === 'JobPosting'
      || Object.values(value).some(containsPosting)));
   try { if (containsPosting(JSON.parse(script.textContent || '{}'))) script.remove(); }
   catch { /* leave unrelated malformed scripts to their owner */ }
  });
  return;
 }
 // JobPosting is only valid on a single active job detail.
 // The build plugin owns the metadata of archived and bridge pages.
 // Guard 1: slug set but no active job found → expired/orphan page.
 if (initialJobSlug && !selectedJob) {
 return;
 }
 // Guard 2: page has __EXPIRED_JOB_DATA__ seeded by build plugin → expired page.
 // This catches the case where an expired slug also appears in an active job's
 // previousSlugs (slug rename history), making selectedJob non-null.
 if (hasSeededExpiredData()) {
 return;
 }
 // Guard 3: bridge page (old slug redirect) — build plugin handles schema.
 if (bridgeTargetSlug) {
 return;
 }
 // The builder is still loading (or did not load): the static JobPosting stays.
 if (!jobDetailRuntime) return;

 const jobsForSchema = [selectedJob];
 const jobPostings = jobsForSchema.map((job) => jobDetailRuntime.buildDetailJobPosting(job, {
 locale,
 canonicalUrl: `${window.location.origin}${buildJobPath(job)}`,
 origin: window.location.origin,
 rawLogo: companyLogoUrl(job),
 })).filter((p): p is NonNullable<typeof p> => p !== null);

 // FRO: If viewing a single job but we can't generate a valid schema
 // (e.g., slim index loaded first without description), preserve the
 // static HTML's JobPosting injected by the build plugin. The full data
 // will load shortly and re-trigger this effect with a valid schema.
 // Unconditional (2026-10-24): the static page always carries JobPosting,
 // whatever the provenance of its date, so the SPA must never strip it —
 // Googlebot renders this effect.
 if (selectedJob && jobPostings.length === 0) {
 return;
 }

 const script = document.createElement('script');
 script.type = 'application/ld+json';
 script.id = 'jobposting-structured-data';
 script.textContent = JSON.stringify({
 '@context': 'https://schema.org',
 '@graph': jobPostings,
 });

 // Remove any pre-existing JobPosting JSON-LD — both the SPA's own script
 // (identified by ID) and any static-HTML scripts injected by the build plugin
 // (which may lack this ID). This prevents duplicate/conflicting schemas.
 const prev = document.getElementById('jobposting-structured-data');
 if (prev) prev.remove();
 document.querySelectorAll('script[type="application/ld+json"]').forEach(el => {
 if (el.id === 'jobposting-structured-data') return; // already removed above
 try {
 const data = JSON.parse(el.textContent || '');
 const hasJobPosting = (obj: unknown): boolean => {
 if (!obj || typeof obj !== 'object') return false;
 const o = obj as Record<string, unknown>;
 if (o['@type'] === 'JobPosting') return true;
 if (Array.isArray(o['@graph'])) return (o['@graph'] as unknown[]).some(hasJobPosting);
 return false;
 };
 if (hasJobPosting(data)) el.remove();
 } catch { /* non-JSON or malformed — leave it */ }
 });
 if (jobPostings.length > 0) document.head.appendChild(script);

 return () => {
 const el = document.getElementById('jobposting-structured-data');
 if (el) el.remove();
 };
 }, [jobs, pagedJobs, locale, selectedJob, initialJobSlug, expiredJob, bridgeTargetSlug, isSeededExpiredDetail, jobDetailRuntime]);

 // ── ItemList JSON-LD (docs/seo-action-plan-apr2026.md) ───────────────────
 // Emit a Schema.org ItemList pointing at the currently filtered job list.
 // Helps Google show a rich carousel for /cerca-lavoro-ticino/ plus its
 // sector/city hubs, lifting CTR on the long-tail listing URLs.
 // Skipped on detail view — the JobPosting schema above is authoritative.
 useEffect(() => {
 const ITEMLIST_ID = 'jobboard-itemlist-jsonld';
 const cleanup = () => {
 const el = document.getElementById(ITEMLIST_ID);
 if (el) el.remove();
 };
 if (resultDerivationPending) return;

 // Skip ONLY on a real job-detail view. Search/company/location landing
 // pages also set initialJobSlug but render a job LIST, so they should still
 // emit ItemList for rich SERP carousels (previously suppressed by the bare
 // initialJobSlug check → landings shipped BreadcrumbList only).
 const isLandingList = !!(searchSlugFilter || companySlugFilter || locationSlugFilter || editorialLandingDescriptor);
 if (selectedJob || (initialJobSlug && !isLandingList)) {
 cleanup();
 return;
 }
 if (filteredJobs.length === 0) {
 cleanup();
 return;
 }

 const origin = typeof window !== 'undefined' && window.location?.origin
 ? window.location.origin
 : 'https://frontaliereticino.ch';

 const MAX_ITEMS = 20;
 const items = filteredJobs
 .slice(0, MAX_ITEMS)
 .map((job, index) => {
 const slug = deriveLocalizedJobSlug(job, locale);
 if (!slug) return null;
 const href = buildPath({ activeTab: 'job-board' as any, jobSlug: slug }, locale);
 const url = `${origin}${href}`;
 const localizedTitle = localizedJobDisplayTitle(job, locale);
 const cleanTitle = sanitizeJobTitle(localizedTitle);
 const name = job.company
 ? `${cleanTitle} — ${job.company}`
 : cleanTitle;
 return {
 '@type': 'ListItem',
 position: index + 1,
 url,
 name: name.slice(0, 110),
 };
 })
 .filter((x): x is { '@type': 'ListItem'; position: number; url: string; name: string } => x !== null);

 if (items.length === 0) {
 cleanup();
 return;
 }

 const listName = companyDisplayName
 ? `${companyDisplayName} — ${t('jobBoard.title', cantonI18n)}`
 : searchHeadingQuery
 ? t('jobBoard.searchPageTitle', { query: searchHeadingQuery })
 : selectedSector !== 'all'
 ? `${jobSectorFamilyLabel(jobSectorFamily(selectedSector), locale)} — ${t('jobBoard.title', cantonI18n)}`
 : selectedLocation !== 'all'
 ? `${selectedLocation} — ${t('jobBoard.title', cantonI18n)}`
 : t('jobBoard.title', cantonI18n);

 const itemList = {
 '@context': 'https://schema.org',
 '@type': 'ItemList',
 name: listName,
 numberOfItems: items.length,
 itemListOrder: 'https://schema.org/ItemListOrderDescending',
 itemListElement: items,
 };

 cleanup();
 const script = document.createElement('script');
 script.type = 'application/ld+json';
 script.id = ITEMLIST_ID;
 script.textContent = JSON.stringify(itemList);
 document.head.appendChild(script);

 return cleanup;
 }, [filteredJobs, locale, selectedJob, initialJobSlug, selectedSector, selectedLocation, companyDisplayName, searchSlugFilter, companySlugFilter, locationSlugFilter, editorialLandingDescriptor, searchHeadingQuery, cantonI18n, t, resultDerivationPending]);

 const daysSincePosted = (dateStr: string) => {
 if (!dateStr || !Number.isFinite(Date.parse(dateStr))) return ({
 it: 'Data di pubblicazione non verificata', en: 'Publication date unverified',
 de: 'Veröffentlichungsdatum ungeprüft', fr: 'Date de publication non vérifiée',
 })[locale];
 const diff = Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000);
 if (diff === 0) return t('jobBoard.today');
 if (diff === 1) return t('jobBoard.yesterday');
 if (diff > LONG_ONLINE_DAYS) return t('jobBoard.onlineLongTime');
 return t('jobBoard.daysAgo', { days: String(diff) });
 };

 const isNewJob = (job: JobListing) => {
 return isJobNewAt(job, Date.now());
 };

 const buildJobPath = (jobOrSlug?: JobListing | string) => {
 if (isSpontaneousJob(jobOrSlug)) return window.location.pathname;
 const localizedSlug =
 typeof jobOrSlug === 'string'
 ? String(jobOrSlug || '').trim()
 : jobOrSlug
 ? deriveLocalizedJobSlug(jobOrSlug, locale)
 : '';
 // Defense-in-depth: if no slug resolved, return current pathname
 // instead of the listing page URL to preserve static HTML canonical.
 if (!localizedSlug) return window.location.pathname;
 // Canton-aware section: the per-job static page is emitted under the job's
 // OWN canton (/cerca-lavoro-zurigo/<slug>/), NOT the legacy TI default.
 // Without jobBoardCanton, buildPath() falls back to table.jobBoard
 // ('cerca-lavoro-ticino') and every non-TI job link collapses onto the TI // cathedral-allow: prose comment, not a declaration
 // section — the SPA was overwriting the (correct) static card hrefs with
 // TI ones on hydration. Object branch resolves from the job exactly like
 // the build emitter (renderJobCardLi → resolveJobCanton); string branch
 // looks the canton up in the registered slug map (_canton).
 const jobCanton =
 typeof jobOrSlug === 'string'
 ? getJobMetaForSlug(jobOrSlug.trim())?.canton
 : jobOrSlug
 ? resolveJobCanton(jobOrSlug)
 : undefined;
 return buildPath({
 activeTab: 'job-board' as any,
 ...(jobCanton ? { jobBoardCanton: String(jobCanton).toUpperCase() } : {}),
 ...(localizedSlug ? { jobSlug: localizedSlug } : {}),
 }, locale);
 };

 // Editorial hub links (city / sector / type lists rendered on a canton
 // landing) carry their canton in the build-provided href's section segment.
 // The previous `href.split('/').filter(Boolean).pop()` + buildPath() WITHOUT
 // a canton stripped that section and rebuilt every link under the legacy TI
 // default. Recover the canton via the router's parsePath() (single source of
 // truth) so href + SPA nav stay on the right section. We deliberately keep
 // driving navigation through onJobRouteChange (jobSlug, NO staticOverlay) —
 // a city/sector hub URL parses to staticOverlay:true, and App skips the
 // React <main> on staticOverlay, so a soft-nav there would blank the page.
 const hubLinkRoute = (rawHref?: string): { canton?: string; slug: string } => {
 const path = String(rawHref || '').replace(/^https?:\/\/[^/]+/, '').split('?')[0];
 if (!path) return { slug: '' };
 const r = parsePath(path).route;
 const hasInner = !!(r.jobSlug || r.jobBoardCity || r.jobBoardSector);
 // Build never emits a 2+-level hub path under a canton section (every
 // canonicalPath is `${section}/${slug}`), so the terminal segment is the
 // slug. Uppercase the canton for parity with buildJobPath / getJobMetaForSlug
 // (parsePath already returns uppercase ISO keys; this just makes it explicit).
 const parts = path.split('/').filter(Boolean);
 const slug = hasInner && parts.length ? parts[parts.length - 1] : '';
 return { canton: r.jobBoardCanton ? String(r.jobBoardCanton).toUpperCase() : undefined, slug };
 };

 // Anchor href for an editorial hub link, canton-aware. Falls back to the
 // job-board root when the href has no inner slug.
 const buildHubHref = (rawHref?: string): string => {
 const { canton, slug } = hubLinkRoute(rawHref);
 return buildPath({
 activeTab: 'job-board' as any,
 ...(canton ? { jobBoardCanton: canton } : {}),
 ...(slug ? { jobSlug: slug } : {}),
 }, locale);
 };

 // Hooks must stay outside the conditional detail/gate branches below. The
 // handler is enabled only for the anonymous active-job gate; all other views
 // still get a stable no-op callback from the same hook invocation.
 const gateCopyTitle = selectedJob ? sanitizeJobTitle(localizedJobDisplayTitle(selectedJob, locale)) : '';
 const gateCopyCompany = selectedJob?.company;
 const gateCopyUrl = selectedJob
 ? `${PUBLIC_SITE_URL}${buildJobPath(selectedJob)}`
 : `${PUBLIC_SITE_URL}/`;
 const handleGateCopy = useJobCopyAttribution({
 enabled: !!selectedJob && !hasAccess && authResolved,
 jobTitle: gateCopyTitle,
 company: gateCopyCompany,
 url: gateCopyUrl,
 lead: t('jobBoard.copyAttribution.lead'),
 analyticsValue: selectedJob ? `${gateCopyCompany}_${gateCopyTitle}` : undefined,
 });

 useEffect(() => {
 // FRO: Expired job soft-landing pages — preserve static HTML metadata.
 // When we're on an expired job URL (initialJobSlug set, no selectedJob in
 // active dataset, and expiredJob resolved), the build plugin already injected
 // correct title, canonical, meta description, and structured data into the
 // static HTML. Skip all dynamic metadata updates to prevent overwriting.
 if (initialJobSlug && !selectedJob && (expiredJob || hasSeededExpiredData())) {
 return;
 }

 // When we're on a job detail URL but the job data is still loading
 // (selectedJob is null because jobs[] is empty or the job hasn't been
 // matched yet), preserve the static HTML metadata that the build plugin
 // already injected. Without this guard the canonical/title/OG tags would
 // momentarily revert to the generic listing-page values.
 if (initialJobSlug && !selectedJob && !companySlugFilter && !locationSlugFilter && !searchSlugFilter && !editorialLandingDescriptor) {
 return;
 }

 // FRO-SEO: When the user arrived via a previousSlug (bridge page), the
 // build plugin already set the correct canonical pointing to the current
 // slug URL. The SPA should NOT overwrite it — deriveLocalizedJobSlug()
 // would produce the current slug which differs from the URL, creating a
 // canonical mismatch that confuses Google's JS renderer.
 if (selectedJob && initialJobSlug) {
 const currentSlug = deriveLocalizedJobSlug(selectedJob, locale);
 // Check if initialJobSlug matches ANY current locale slug (not a previousSlug)
 const isCurrentSlug = currentSlug === initialJobSlug ||
 selectedJob.slug === initialJobSlug ||
 (['it', 'en', 'de', 'fr'] as const).some(l => deriveLocalizedJobSlug(selectedJob, l) === initialJobSlug);
 if (!isCurrentSlug) {
 // URL slug is a previousSlug → preserve static HTML canonical (already
 // points to the current slug via bridge page mechanism).
 // Still update title/description for user experience.
 const localizedDescription = selectedJob.descriptionByLocale?.[locale] ?? selectedJob.description;
 const localizedTitle = sanitizeJobTitle(localizedJobDisplayTitle(selectedJob, locale));
 // Prefer the offer LOCATION over the brand suffix: the city rides in the
 // headline and " | Frontaliere Ticino" is dropped first when over the cap.
 const prevSlugCity = isMultiLocation(selectedJob.location) ? '' : String(selectedJob.location || '').trim();
 document.title = buildJobTitleWithLocation(localizedTitle, selectedJob.company, prevSlugCity, locale);
 const metaDesc = document.querySelector('meta[name="description"]');
 if (metaDesc) metaDesc.setAttribute('content', String(localizedDescription || '').slice(0, 160));
 return;
 }
 }

 // Defense-in-depth: if we're on a job detail URL (initialJobSlug is set)
 // but selectedJob is null, NEVER fall through to listing-page canonical.
 // Use the URL slug as canonical source instead of null.
 const canonicalSlugSource = selectedJob
 ? selectedJob
 : (companySlugFilter || locationSlugFilter || searchSlugFilter || editorialLandingDescriptor) && initialJobSlug
 ? initialJobSlug
 : initialJobSlug || selectedJob;
 // Canonical origin is the production host, never `window.location.origin`
 // (a preview/www/shard origin would leak into the canonical). And on a path
 // served with its own HTML the build-emitted canonical wins: see
 // services/seo/staticHeadAuthority.ts.
 const canonicalHref = `${PUBLIC_SITE_URL}${buildJobPath(canonicalSlugSource)}`;
 applyCanonicalHref(canonicalHref);

 if (selectedJob) {
 const localizedDescription = selectedJob.descriptionByLocale?.[locale] ?? selectedJob.description;
 const localizedTitle = sanitizeJobTitle(localizedJobDisplayTitle(selectedJob, locale));
 // Prefer the offer LOCATION over the brand suffix: the city rides inside the
 // headline ("{role} — {company} a {city}") and " | Frontaliere Ticino" is the
 // first thing dropped when the title exceeds the SERP cap. Mirrors the static
 // SSG composer so static <title> and JS-rendered document.title agree.
 const jobCity = isMultiLocation(selectedJob.location) ? '' : String(selectedJob.location || '').trim();
 const fullTitle = buildJobTitleWithLocation(localizedTitle, selectedJob.company, jobCity, locale);
 const descSnippet = String(localizedDescription || '').slice(0, 160);
 document.title = fullTitle;
 const metaDesc = document.querySelector('meta[name="description"]');
 if (metaDesc) {
 metaDesc.setAttribute('content', descSnippet);
 }

 // Set all OG tags so they stay consistent with the job detail page,
 // even if seoService.updateMetaTags runs later with generic fallbacks.
 const ogLocaleMap: Record<string, string> = { it: 'it_CH', en: 'en_US', de: 'de_CH', fr: 'fr_CH' };
 const setOg = (prop: string, val: string) => {
 let el = document.querySelector(`meta[property="${prop}"]`);
 if (!el) { el = document.createElement('meta'); el.setAttribute('property', prop); document.head.appendChild(el); }
 el.setAttribute('content', val);
 };
 setOg('og:title', fullTitle);
 setOg('og:description', descSnippet);
 setOg('og:url', canonicalHref);
 setOg('og:type', 'article');
 setOg('og:locale', ogLocaleMap[locale] || 'it_CH');
 setOg('og:site_name', 'Frontaliere Ticino');

 // Ensure the html lang attribute matches the active locale
 document.documentElement.lang = locale;
 return;
 }

 // Company page: canonical already set to self-referencing URL via canonicalSlugSource above
 if (companySlugFilter && initialJobSlug) {
 const ogUrl = document.querySelector('meta[property="og:url"]');
 if (ogUrl) ogUrl.setAttribute('content', canonicalHref);
 return;
 }

 // Location page: canonical already set to self-referencing URL via canonicalSlugSource above
 if (locationSlugFilter && initialJobSlug) {
 const ogUrl = document.querySelector('meta[property="og:url"]');
 if (ogUrl) ogUrl.setAttribute('content', canonicalHref);
 return;
 }

 const editorialLandingModel = editorialOfficialGazetteLanding || editorialJobTodayLanding || editorialLocationLanding || editorialLocationTypeLanding || editorialLocationSectorLanding || editorialSectorRegionLanding || editorialNursesHubLanding || editorialPartTimeLanding || editorialCareVariantLanding;
 if (editorialLandingModel) {
 const canonicalPath = buildPath({ activeTab: 'job-board', jobSlug: editorialLandingModel.slug }, locale);
 const editorialCanonicalHref = `${PUBLIC_SITE_URL}${canonicalPath}`;
 applyCanonicalHref(editorialCanonicalHref);
 // Brand suffix is the first thing dropped when the (often place-bearing)
 // landing headline would push the title past the SERP cap.
 document.title = buildTitleWithBrand(editorialLandingModel.title);
 const metaDesc = document.querySelector('meta[name="description"]');
 if (metaDesc) {
 metaDesc.setAttribute('content', editorialLandingModel.description);
 }
 const ogUrl = document.querySelector('meta[property="og:url"]');
 if (ogUrl) ogUrl.setAttribute('content', editorialCanonicalHref);
 Analytics.trackSelectContent('editorial_landing_view', editorialLandingDescriptor?.kind ?? 'unknown');
 }
 }, [locale, selectedJob, expiredJob, initialJobSlug, jobs, companySlugFilter, locationSlugFilter, searchSlugFilter, editorialOfficialGazetteLanding, editorialJobTodayLanding, editorialLocationLanding, editorialLocationTypeLanding, editorialLocationSectorLanding, editorialSectorRegionLanding, editorialNursesHubLanding, editorialCareVariantLanding]);

 // Track job page views in Firestore (for newsletter popularity ranking).
 // Pass the whole job so trackJobView can write under the canonical IT slug
 // (slugByLocale.it) instead of the locale-flattened variant. Re-fires when
 // slugByLocale.it becomes available after the per-job detail file loads,
 // and the in-function debounce (keyed on job.id) prevents double counting.
 useEffect(() => {
 if (!selectedJob?.slug) return;
 trackJobView(selectedJob);
 // Per-ad publisher analytics (no-op unless this is a publisher-submitted ad).
 trackPublisherJobView(selectedJob as { publisherJobId?: string | null });
 // Personalization: track behavior for scoring (uses locale slug, fine here)
 if (enablePersonalization && selectedJob) {
 trackJobViewBehavior({
 slug: selectedJob.slug,
 category: selectedJob.category || 'other',
 company: selectedJob.company || '',
 location: selectedJob.addressLocality || selectedJob.location || '',
 });
 setBehaviorData(getBehaviorData());
 }
 }, [selectedJob?.slug, selectedJob?.slugByLocale?.it, enablePersonalization]);

 useEffect(() => {
 if (!selectedJob || !authResolved || newsletterAutologinInFlight) return;
 Analytics.trackJobApplicationStep({ jobId: String(selectedJob.id), jobSlug: selectedJob.slugByLocale?.it || selectedJob.slug || '', employerKey: selectedJob.companyKey || undefined }, 'detail_view');
 }, [selectedJob?.id, selectedJob?.slugByLocale?.it, authResolved, newsletterAutologinInFlight]);

 useEffect(() => {
 if (!authResolved || !authGateOpen || hasAccess) return;
 const focusedJob = pendingJob || selectedJob;
 if (focusedJob) {
 saveAuthJobContext({
 slug: focusedJob.slug || null,
 company: focusedJob.company || null,
 title: sanitizeJobTitle(jobDisplayTitle(focusedJob)),
 location: focusedJob.location || focusedJob.addressLocality || null,
  category: focusedJob.category || null,
  searchQuery: searchQuery.trim() || null,
  surface: 'modal',
  variant: gateVariant,
  experimentId: gateExperimentId,
 });
 }
 void promptOneTap({ surface: 'job_gate_modal' });
 }, [authResolved, authGateOpen, hasAccess, pendingJob, selectedJob]);

 // Close auth gate modal on Escape key
 useEffect(() => {
 if (!authGateOpen) return;
 const handleKeyDown = (e: KeyboardEvent) => {
 if (e.key === 'Escape') {
 dismissAuthGate('modal');
 }
 };
 window.addEventListener('keydown', handleKeyDown);
 return () => window.removeEventListener('keydown', handleKeyDown);
 }, [authGateOpen, gateVariant, pendingJob, selectedJob]);

 useEffect(() => {
 if (!authResolved || !selectedJob || hasAccess || !jobGate.ready) return;
 const gate = document.getElementById('job-auth-gate');
 if (!gate) return;
 const onVisible = () => {
 // The gate is inline content, not a floating prompt: it must not reserve the
 // popup queue and block the activity banner from appearing.
 gate.dataset.viewerPromptJobId = String(selectedJob.id);
  gate.dataset.viewerPromptVisibleAt = String(Date.now());
 const exposureKey = `${selectedJob.id}:inline:${gateExperimentId}:${gateVariant}`;
 if (jobAuthExposureRef.current === exposureKey) return;
 jobAuthExposureRef.current = exposureKey;
 recordJobGateExposure(jobGate);
 authUnlockCandidateRef.current = selectedJob.id;
 saveAuthJobContext({
 slug: selectedJob.slug || null,
 company: selectedJob.company || null,
 location: selectedJob.location || selectedJob.addressLocality || null,
 category: selectedJob.category || null,
 surface: 'inline',
 variant: gateVariant,
 experimentId: gateExperimentId,
 });
 void promptOneTap({ surface: 'job_gate_inline' });
 const context = buildJobTrackingContext(selectedJob);
 const telemetry = {
  surface: 'inline' as const,
  authState: 'anonymous' as const,
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: context.jobSlug,
 };
 Analytics.trackJobAuthGate('view', telemetry);
 Analytics.trackJobAuthFunnel('gate_view', {
  ...context,
  surface: 'inline',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: context.jobSlug,
 });
 };
 if (typeof IntersectionObserver === 'undefined') return;
 const observer = new IntersectionObserver((entries) => {
  if (!entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.1)) return;
  observer.disconnect();
  onVisible();
 }, { threshold: 0.1 });
 observer.observe(gate);
 return () => { observer.disconnect(); };
 }, [authResolved, selectedJob?.id, hasAccess, jobGate.ready, gateVariant, gateExperimentId, newsletterAutologinInFlight]);

 useEffect(() => {
 // Wait for auth to resolve before rendering GIS buttons: a stored session
 // must not flash them. For an anonymous visitor the listener may not be
 // active yet; handleOneTapResponse starts it when GIS signs in.
 if (!authResolved) return;

 let cancelled = false;

 const mountGoogleButton = async (
  buttonContainer: HTMLDivElement | null,
  setReady: React.Dispatch<React.SetStateAction<boolean>>,
  active: boolean,
  surface: 'inline' | 'modal',
 ) => {
 if (!active || !buttonContainer) {
 setReady(false);
 return;
 }

 try {
 const job = surface === 'inline' ? selectedJob : pendingJob || selectedJob;
 const context = job ? buildJobTrackingContext(job) : { jobSlug: null };
 // Use renderGoogleButton directly (same approach as profile page).
 await renderGoogleButton(buttonContainer, {
  theme: 'outline',
  size: 'large',
  text: 'signin_with',
  click_listener: () => {
   const telemetry = {
    surface,
    method: 'google' as const,
    authState: 'anonymous' as const,
    variant: gateVariant,
    experimentId: gateExperimentId,
    jobSlug: context.jobSlug,
   };
   Analytics.trackJobAuthGate('method_click', telemetry);
   Analytics.trackJobAuthFunnel('auth_method_click', {
    ...context,
    method: 'google',
    surface,
    authState: 'anonymous',
    variant: gateVariant,
    experimentId: gateExperimentId,
    jobSlug: context.jobSlug,
   });
  },
 });
 if (cancelled) return;
 // Check if GIS rendered children (same readiness check as profile page)
 if (buttonContainer.children.length > 0) {
 setReady(true);
 } else {
 // GIS may need more time — check again after a short delay
 await new Promise(r => setTimeout(r, 500));
 if (cancelled) return;
 setReady(buttonContainer.children.length > 0);
 }
 } catch (error) {
 if (cancelled) return;
 setReady(false);
 reportCaughtError(error, 'jobBoard.renderGoogleButton');
 }
 };

 void mountGoogleButton(modalGoogleButtonRef.current, setModalGoogleButtonReady, authGateOpen && !hasAccess, 'modal');
 void mountGoogleButton(inlineGoogleButtonRef.current, setInlineGoogleButtonReady, Boolean(selectedJob && !hasAccess), 'inline');

 return () => {
 cancelled = true;
 };
 }, [authResolved, authGateOpen, hasAccess, locale, selectedJob, pendingJob, gateVariant, gateExperimentId]);

 useEffect(() => {
 const becameLoggedIn = !wasLoggedInRef.current && isLoggedIn;
 wasLoggedInRef.current = isLoggedIn;

 if (!authResolved || !isLoggedIn) return;
 if (!becameLoggedIn) return;

 const unlockedJob =
 pendingJob && authUnlockCandidateRef.current === pendingJob.id
 ? pendingJob
 : selectedJob && authUnlockCandidateRef.current === selectedJob.id
 ? selectedJob
 : null;
 if (!unlockedJob) return;

 authUnlockCandidateRef.current = null;

 const userEmail = getAuthEmail(authUser);
 const sourceSuffix = `:${unlockedJob.company}:${sanitizeJobTitle(unlockedJob.title).slice(0, 60)}`;
 const emailDomain = String(userEmail || '').split('@')[1] || 'unknown';
 const jobContext = buildJobTrackingContext(unlockedJob);

 void autoNewsletterSubscribe(userEmail || undefined, `job_gate_google${sourceSuffix}`, 'authenticated', undefined, unlockedJob).then((consented) => {
  if (consented) Analytics.trackNewsletter('subscribe', emailDomain, {
   sourceChannel: 'job_gate',
   sourceCta: 'job_gate_google_unlock',
   sourcePage: typeof window !== 'undefined' ? window.location.pathname : undefined,
   jobSlug: jobContext.jobSlug,
   registrationMethod: 'authenticated',
  });
 });
 setAuthNotice(null);
 setAuthError(null);
 setAuthGateOpen(false);
 releaseSlot('job-auth-gate');
 // auth_success is not emitted here: services/authService counts the Google
 // sign-in, which this effect misses when App remounts the board on the uid.
 Analytics.trackSelectContent('job_board_open_detail', `${unlockedJob.company}_${unlockedJob.title}`);

 const nextSlug = deriveLocalizedJobSlug(unlockedJob, locale);
 setPendingJob(null);
 if (!selectedJob || selectedJob.id !== unlockedJob.id || initialJobSlug !== nextSlug) {
 onJobRouteChange?.(nextSlug, resolveJobCanton(unlockedJob));
 }
 }, [authResolved, authUser, initialJobSlug, isLoggedIn, locale, onJobRouteChange, pendingJob, selectedJob]);

 useEffect(() => {
 if (!authResolved || !hasAccess) return;
 const redirectSlug = readJobAuthRedirectSlug();
 if (!redirectSlug) return;

 clearJobAuthRedirectSlug();
 authUnlockCandidateRef.current = null;
 setAuthGateOpen(false);
 setPendingJob(null);
 setAuthError(null);
 releaseSlot('job-auth-gate');

 if (initialJobSlug === redirectSlug) return;
 onJobRouteChange?.(redirectSlug, getJobMetaForSlug(redirectSlug)?.canton);
 }, [authResolved, hasAccess, initialJobSlug, onJobRouteChange]);

 // How a job opens, and what is kept of the list. Assigned on every render and
 // read through the ref, so openDetail stays stable for the memoised cards.
 const openJobRef = useRef<(job: JobListing, preserveJourney: boolean, followsLink: boolean, showInPlace: () => void) => void>(() => {});
 openJobRef.current = (job, preserveJourney, followsLink, show) => {
  // The ad opens inside the app: its runtime starts ahead of the render that needs it.
  const showInPlace = () => { void loadJobDetailRuntime().catch(() => {}); show(); };
  const attempt = ++detailOpenAttemptRef.current;
  const href = buildJobPath(job);
  // A job without a slug resolves to the page already on screen.
  const loadsPage = followsLink || (href !== window.location.pathname && (
   (!preserveJourney && opensJobsAsDocuments()) || shouldOpenJobWithPageLoad({
    ...readOfferwallPageState(),
    directOpen: !preserveJourney,
    offersOfferwall: offersRewardedApplication(job),
    bot: shouldBypassAssistedApplicationExperiment,
   })));
  if (!preserveJourney) Analytics.trackJobApplicationStep({ jobId: String(job.id), jobSlug: job.slugByLocale?.it || job.slug || '', employerKey: job.companyKey || undefined }, 'list_select', loadsPage ? { transport_type: 'beacon' } : undefined);
  const position = { page, scrollY: window.scrollY, query: searchQuery.trim() };
  if (!isJobDetailView) {
   // The visitor moved on from a list still waiting to be put back.
   pendingListReturnRef.current = null;
   listViewRef.current = {
    ...position,
    listUrl: `${window.location.pathname}${window.location.search}`,
    mobileJobLimit,
    category: selectedCategory,
    contract: selectedContract,
    company: selectedCompany,
    dateRange: selectedDateRange,
    location: selectedLocation,
    sector: selectedSector,
    newOnly: showNewOnly,
    sinceLastVisitOnly: showSinceLastVisitOnly,
    savedOnly: showSavedOnly,
   };
  }
  // A job page reached with a load still owes the list its own state: a
  // related job opened from it must not replace that with the job page's.
  if (!(isJobDetailView && detailListReturnRef.current)) savedListState.current = position;
  if (!loadsPage) {
   showInPlace();
   return;
  }
  if (followsLink) {
   // nav-v1: the browser is following the link; only the list is kept.
   parkJobList(href, listViewRef.current);
   return;
  }
  const from = window.location.pathname;
  void jobPageExists(href).then((exists) => {
   // A later click or navigation wins over this one.
   if (attempt !== detailOpenAttemptRef.current || window.location.pathname !== from) return;
   if (exists) leaveForJobPage(href, listViewRef.current);
   else showInPlace();
  });
 };

 // Reading the public description never scrolls to or activates the auth gate.
 const openDetail = useCallback((job: JobListing, preserveJourney = false, tap?: React.MouseEvent<HTMLAnchorElement>) => {
  const followsLink = !!tap && followsPublishedPage(tap.currentTarget);
  if (!followsLink) {
   tap?.preventDefault();
   if (!authResolved || isSpontaneousJob(job)) return;
  }
 // Public description first; sign-in is required only to continue to application.
 openJobRef.current(job, preserveJourney, followsLink, () => {
 // Defer the heavier detail render while the parent keeps URL/history synchronous.
 startTransition(() => {
  onJobRouteChange?.(deriveLocalizedJobSlug(job, locale), resolveJobCanton(job));
 });
 window.scrollTo({ top: 0, behavior: 'instant' });
 });
 Analytics.trackSelectContent('job_board_open_detail', `${job.company}_${job.title}`);
 if (enablePersonalization && behaviorData) {
 const { score, topSignal } = computePersonalScore(job, behaviorData, userProfile ?? null, jobMatchProfile);
 if (score > 0) {
 Analytics.trackJobMatchClick(topSignal, score);
 }
 }
 }, [authResolved, onJobRouteChange, locale, enablePersonalization, behaviorData, userProfile, jobMatchProfile]);

 const renderJobCard = (job: JobListing, alsoFrom?: readonly string[]) => (
 <JobCard
 key={buildListingDedupKey(job)}
 job={job}
 jobHref={buildJobPath(job)}
 salary={formatSalary(job, locale)}
 logo={companyLogoUrl(job)}
 isNew={isNewJob(job)}
 postedLabel={daysSincePosted(job.displayPostingDate)}
 locale={locale}
 t={t}
 onSelect={openDetail}
 linkRef={jobLinkRef}
 saved={savedJobIds.has(job.id)}
 onToggleSave={handleToggleSaveFromList}
 alsoFrom={alsoFrom}
 />
 );

 // Device-split in-feed ad, reused across every SPA job-list surface (main
 // list + editorial-landing sections). Mobile vs desktop slot mirrors the
 // static `infeedAdListItemHtml`; cadence is the shared `shouldPlaceInfeedAd`.
 const renderInfeedAd = (keySuffix: string, experimentVariant?: InfeedAdVariant): React.ReactNode => {
 const cfg = isMobile ? AD_SLOTS.JOBLIST_INFEED_MOBILE : AD_SLOTS.JOBLIST_INFEED_DESKTOP;
 // AdSenseBanner owns both the registry reserve and its terminal collapse.
 return (
 <div
 key={`infeed-${isMobile ? 'm' : 'd'}-${keySuffix}-${adRefreshKey}`}

 {...(experimentVariant ? {
   'data-ad-experiment': INFEED_AD_EXPERIMENT_ID,
   'data-ad-variant': experimentVariant,
 } : {})}
 >
 <AdSenseBanner
 placement={`joblist-infeed-${keySuffix}`}
 adSlot={cfg.slot}
 adFormat={cfg.format}
 fullWidthResponsive={cfg.fullWidthResponsive}
 className="my-3"
 />
 </div>
 );
 };

 const loadingInfeedAdSlots = resultsResolving && isUnfilteredListing && loadingCardCount > 0
  ? Array.from({ length: loadingCardCount }, (_, index) => index + 1)
   .filter((position) => position < loadingCardCount)
   .filter((position) => shouldPlaceInfeedAd(position, {
    canton: initialFilterCanton,
    adExperimentActive,
   }))
   .map((afterCard) => ({
    afterCard,
    minHeight: (isMobile ? AD_SLOTS.JOBLIST_INFEED_MOBILE : AD_SLOTS.JOBLIST_INFEED_DESKTOP).placeholderMinHeight,
   }))
  : [];

 // Interleave one in-feed ad after every Nth job card (shared `shouldPlaceInfeedAd`
 // cadence), never after the last card. Used by the editorial-landing sections;
 // the canonical main list inlines the same logic at its `displayJobs.map`.
 const renderJobListWithAds = (jobs: JobListing[], keyPrefix: string): React.ReactNode[] =>
 jobs.flatMap((job, i) => {
 const nodes: React.ReactNode[] = [renderJobCard(job)];
 if (i + 1 < jobs.length && shouldPlaceInfeedAd(i + 1)) {
 nodes.push(renderInfeedAd(`${keyPrefix}-${i}`));
 }
 return nodes;
 });

 const dismissAuthGate = (surface: 'modal' | 'inline' = 'modal') => {
  const jobToTrack = pendingJob || selectedJob;
  const jobContext = jobToTrack ? buildJobTrackingContext(jobToTrack) : { jobSlug: null };
  Analytics.trackJobAuthGate('dismiss', {
   surface,
   method: 'unknown',
   authState: 'anonymous',
   variant: gateVariant,
   experimentId: gateExperimentId,
   jobSlug: jobContext.jobSlug,
  });
  Analytics.trackJobAuthFunnel('gate_dismiss', {
   ...jobContext,
   surface,
   authState: 'anonymous',
   variant: gateVariant,
   experimentId: gateExperimentId,
   jobSlug: jobContext.jobSlug,
  });
  markAuthJobGateDismissed();
  authUnlockCandidateRef.current = null;
  setAuthGateOpen(false);
  releaseSlot('job-auth-gate');
  setPendingJob(null);
  setAuthError(null);
 };

 const handleAuthAndOpen = async (provider: 'google' | 'facebook', surface: 'inline' | 'modal') => {
 const authFn = provider === 'google' ? onGoogleAuthRequired : onFacebookAuthRequired;
 if (!authFn) return;
 setAuthBusy(provider);
 setAuthError(null);
 const jobToTrack = pendingJob || selectedJob;
 const jobContext = jobToTrack ? buildJobTrackingContext(jobToTrack) : { jobSlug: null };
 const redirectSlug = jobToTrack ? deriveLocalizedJobSlug(jobToTrack, locale) : null;
 try {
 // Persist the intended detail target before auth starts. On mobile redirect
 // flows, the browser may navigate away before post-await code runs.
 if (redirectSlug) {
 saveJobAuthRedirectSlug(redirectSlug);
 }
 const result = await authFn();
 if (!result) {
 const redirectProvider = (() => {
 try {
 return sessionStorage.getItem('auth_redirect_provider');
 } catch {
 return null;
 }
 })();
 if (redirectProvider === provider) {
 return;
 }
 clearJobAuthRedirectSlug();
 setAuthError(t('jobBoard.authCancelled'));
 Analytics.trackJobAuthGate('fail', {
  surface,
  method: provider,
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_fail', { method: provider, ...jobContext, ...jobGateFailTags });
 return;
 }
 authUnlockCandidateRef.current = null;
 clearJobAuthRedirectSlug();
 const userEmail = result.email || result.user?.email;
 const sourceSuffix = jobToTrack ? `:${jobToTrack.company}:${sanitizeJobTitle(jobToTrack.title).slice(0, 60)}` : '';
 const consented = await autoNewsletterSubscribe(userEmail, `job_gate_${provider}${sourceSuffix}`, 'authenticated', undefined, jobToTrack);
 setAuthNotice(null);
 const emailDomain = String(userEmail || '').split('@')[1] || 'unknown';
 Analytics.trackJobAuthGate('success', {
  surface,
  method: provider,
  authState: 'registered',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_success', {
  method: provider,
  emailDomain,
  ...jobContext,
  surface,
  authState: 'registered',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 if (consented) Analytics.trackNewsletter('subscribe', emailDomain, {
  sourceChannel: 'job_gate',
  sourceCta: `job_gate_${provider}_unlock`,
  sourcePage: typeof window !== 'undefined' ? window.location.pathname : undefined,
  jobSlug: jobContext.jobSlug,
  registrationMethod: 'authenticated',
 });
 setAuthGateOpen(false);
 releaseSlot('job-auth-gate');
 const jobToOpen = pendingJob || selectedJob;
 setPendingJob(null);
 if (jobToOpen) {
 onJobRouteChange?.(deriveLocalizedJobSlug(jobToOpen, locale), resolveJobCanton(jobToOpen));
 Analytics.trackSelectContent('job_board_open_detail', `${jobToOpen.company}_${jobToOpen.title}`);
 }
 } catch {
 setAuthError(t('jobBoard.authFailed'));
 Analytics.trackJobAuthGate('fail', {
  surface,
  method: provider,
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_fail', { method: provider, ...jobContext, ...jobGateFailTags });
 } finally {
 setAuthBusy(null);
 }
 };

 const handleEmailAccess = async () => {
 const email = emailInput.trim();
 if (!email || !validateEmailStrict(email).valid) { setAuthError(t('newsletter.invalidEmail')); return; }
 setAuthBusy('email');
 setAuthError(null);
 const jobContext = pendingJob ? buildJobTrackingContext(pendingJob) : { jobSlug: null };
 try {
 const sourceSuffix = pendingJob ? `:${pendingJob.company}:${sanitizeJobTitle(pendingJob.title).slice(0, 60)}` : '';
 const consented = await autoNewsletterSubscribe(email, `job_gate_email${sourceSuffix}`, 'email', undefined, pendingJob);
 writeBestEffortLocalStorage(JOB_EMAIL_ACCESS_KEY, email.toLowerCase());
 setEmailAccessGranted(true);
 setAuthNotice({ kind: 'pending', email });
 const emailDomain = email.split('@')[1] || 'unknown';
 Analytics.trackJobAuthGate('success', {
  surface: 'modal',
  method: 'email',
  authState: 'pending_email',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_success', {
  method: 'email',
  emailDomain,
  ...jobContext,
  surface: 'modal',
  authState: 'pending_email',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 if (consented) Analytics.trackNewsletter('subscribe', emailDomain, {
  sourceChannel: 'job_gate',
  sourceCta: 'job_board_email_unlock',
  sourcePage: typeof window !== 'undefined' ? window.location.pathname : undefined,
  jobSlug: jobContext.jobSlug,
  registrationMethod: 'email',
 });
 Analytics.trackSelectContent('job_board_email_access', emailDomain);
 authUnlockCandidateRef.current = null;
 setAuthGateOpen(false);
 releaseSlot('job-auth-gate');
 setEmailInput('');
 const jobToOpen = pendingJob;
 setPendingJob(null);
 if (jobToOpen) {
 onJobRouteChange?.(deriveLocalizedJobSlug(jobToOpen, locale), resolveJobCanton(jobToOpen));
 Analytics.trackSelectContent('job_board_open_detail', `${jobToOpen.company}_${jobToOpen.title}`);
 }
 } catch {
 setAuthError(t('jobBoard.authFailed'));
 Analytics.trackJobAuthGate('fail', {
  surface: 'modal',
  method: 'email',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_fail', { method: 'email', ...jobContext, ...jobGateFailTags });
 } finally {
 setAuthBusy(null);
 }
 };

 /** Inline email access from the gated detail page (no modal) */
 const handleInlineEmailAccess = async (job: JobListing) => {
 const email = emailInput.trim();
 if (!email || !validateEmailStrict(email).valid) { setAuthError(t('newsletter.invalidEmail')); return; }
 setAuthBusy('email');
 setAuthError(null);
 const jobContext = buildJobTrackingContext(job);
 try {
 const consented = await autoNewsletterSubscribe(email, `job_gate:${job.company}:${sanitizeJobTitle(job.title).slice(0, 60)}`, 'email', 'job_board_email_unlock', job);
 writeBestEffortLocalStorage(JOB_EMAIL_ACCESS_KEY, email.toLowerCase());
 setEmailAccessGranted(true);
 setAuthNotice({ kind: 'pending', email });
 const emailDomain = email.split('@')[1] || 'unknown';
 Analytics.trackJobAuthGate('success', {
  surface: 'inline',
  method: 'email',
  authState: 'pending_email',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_success', {
  method: 'email',
  emailDomain,
  ...jobContext,
  surface: 'inline',
  authState: 'pending_email',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 if (consented) Analytics.trackNewsletter('subscribe', emailDomain, {
  sourceChannel: 'job_gate',
  sourceCta: 'job_gate_email_unlock',
  sourcePage: typeof window !== 'undefined' ? window.location.pathname : undefined,
  jobSlug: jobContext.jobSlug,
  registrationMethod: 'email',
 });
 authUnlockCandidateRef.current = null;
 setEmailInput('');
 // No need to route — the component will re-render with hasAccess=true
 Analytics.trackSelectContent('job_board_open_detail', `${job.company}_${job.title}`);
 } catch {
 setAuthError(t('jobBoard.authFailed'));
 Analytics.trackJobAuthGate('fail', {
  surface: 'inline',
  method: 'email',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: jobContext.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_fail', { method: 'email', ...jobContext, ...jobGateFailTags });
 } finally {
 setAuthBusy(null);
 }
 };

 /** Build tracking context for a job to enrich analytics events */
 const buildJobTrackingContext = (job: JobListing) => {
 const title = sanitizeJobTitle(jobDisplayTitle(job));
 const category = normalizeJobCategory(job);
 const location = job.location || '';
 // Extract up to 5 short keywords from title + category
 const keywordParts = [title, category, location, job.company]
 .filter(Boolean)
 .join(' ')
 .toLowerCase()
 .split(/[\s,;|/·–—]+/)
 .filter((w) => w.length > 2 && w.length < 30);
 const keywords = [...new Set(keywordParts)].slice(0, 8).join(',');
 return {
 company: job.company,
 jobTitle: title,
 category,
 location,
 searchQuery: searchQuery.trim() || undefined,
 keywords,
 jobSlug: job.slugByLocale?.it ?? job.slug ?? null,
 };
 };

 const autoNewsletterSubscribe = async (
 email: string | undefined,
 source: string,
 registrationMethod: 'email' | 'authenticated',
 // Explicit CTA id; the fallback reads the registration method, never the
 // source name (`job_gate:<company>:<title>` holds no "email").
 sourceCta: 'job_board_email_unlock' | 'job_board_social_unlock' | undefined,
 // The offer whose company and title `source` carries. The job fields of the
 // document (`job_company`, `job_location`, `job_slug`) must describe the SAME
 // offer: the confirmation email prints the title from `source` next to the
 // company from `job_company`. They used to come from `selectedJob ||
 // sortedJobs[0]` while the list modal stamps `pendingJob` into `source`, so
 // one signup could carry two offers: 5 single-signup documents of March–April
 // 2026 hold the clicked offer's title and another offer's slug (measured
 // 2026-09-25). Every caller now passes the job it stamped.
 job: JobListing | null,
 ): Promise<boolean> => {
 if (!email) return false;
 try {
 const [{ getFirestore }, { getApp }] = await Promise.all([
 import('firebase/firestore'),
 import('@/services/firebase'),
 ]);
 const firestore = getFirestore(await getApp());
 if (!firestore) return false;
 const sourceChannel = 'job_gate' as const;
 const focusedJob = job;
 const jobContext = focusedJob
 ? {
 slug: focusedJob.slug || null,
 company: focusedJob.company || null,
 title: sanitizeJobTitle(jobDisplayTitle(focusedJob)) || null,
 location: focusedJob.location || null,
 category: normalizeJobCategory(focusedJob.category, focusedJob.title) || null,
 searchQuery: searchQuery.trim() || null,
 }
 : {
 slug: null,
 company: null,
 location: null,
 category: null,
 searchQuery: searchQuery.trim() || null,
 };
 await upsertJobGateSubscriber(firestore, {
 email,
 source: source || 'job_board_auth',
 sourceChannel,
 sourcePage: window.location.pathname,
 sourceCta: sourceCta || (registrationMethod === 'email' ? 'job_board_email_unlock' : 'job_board_social_unlock'),
 sourceComponent: 'JobBoard',
   sourceRouteFamily: 'job-board',
   locale: navigator.language || 'it-IT',
   jobContext,
   registrationMethod,
   });
 return true;
 } catch { /* non-critical */ return false; }
 };

 const goToPage = (p: number) => {
 setPage(p);
 setAdRefreshKey((k) => k + 1);
 // A page change is a history entry: Back returns to the previous page of
 // this list, not to the page before the search.
 syncQueryParamsToUrl({ page: p > 1 ? String(p) : null }, 'push');
 window.scrollTo({ top: 0, behavior: 'smooth' });
 };

 const renderPagination = () => {
 if (totalPages <= 1) return null;

 // Build visible page numbers with ellipsis.
 // Mobile: show 1 neighbor around current; Desktop: show 2 neighbors.
 const buildPageNumbers = (): (number | 'ellipsis')[] => {
 const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
 const delta = isMobile ? 1 : 2;
 const pages: (number | 'ellipsis')[] = [];
 const rangeStart = Math.max(2, currentPage - delta);
 const rangeEnd = Math.min(totalPages - 1, currentPage + delta);

 pages.push(1);
 if (rangeStart > 2) pages.push('ellipsis');
 for (let i = rangeStart; i <= rangeEnd; i++) pages.push(i);
 if (rangeEnd < totalPages - 1) pages.push('ellipsis');
 if (totalPages > 1) pages.push(totalPages);
 return pages;
 };

 const pages = buildPageNumbers();
 const btnBase = 'inline-flex items-center justify-center rounded-lg border font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 disabled:cursor-not-allowed';
 const btnSize = 'min-w-[44px] h-11 px-2 text-sm sm:min-w-[44px] sm:h-11 sm:px-3 sm:text-sm';
 const btnIdle = 'border-edge text-subtle bg-surface hover:bg-surface-raised';
 const btnActive = 'border-accent bg-accent text-on-accent hover:bg-accent-hover border-accent bg-accent hover:bg-accent-hover';

 return (
 <nav className="flex items-center gap-1 sm:gap-1.5" aria-label={t('jobBoard.pagination.label') || 'Pagination'}>
 {/* First page */}
 <button
 type="button"
 onClick={() => goToPage(1)}
 disabled={currentPage === 1}
 className={`${btnBase} ${btnSize} ${btnIdle}`}
 aria-label={t('jobBoard.pagination.first') || 'First page'}
 >
 <ChevronsLeft className="w-4 h-4" />
 </button>

 {/* Previous */}
 <button
 type="button"
 onClick={() => goToPage(currentPage - 1)}
 disabled={currentPage === 1}
 className={`${btnBase} ${btnSize} ${btnIdle}`}
 aria-label={t('jobBoard.pagination.prev')}
 >
 <ChevronLeft className="w-4 h-4" />
 </button>

 {/* Page numbers */}
 {pages.map((p, idx) =>
 p === 'ellipsis' ? (
 <span key={`ellipsis-${idx}`} className="px-1 text-muted select-none" aria-hidden>…</span>
 ) : (
 <button
 key={p}
 type="button"
 onClick={() => goToPage(p)}
 className={`${btnBase} ${btnSize} ${p === currentPage ? btnActive : btnIdle}`}
 aria-label={t('jobBoard.pagination.page', { page: p })}
 aria-current={p === currentPage ? 'page' : undefined}
 >
 {p}
 </button>
 )
 )}

 {/* Next */}
 <button
 type="button"
 onClick={() => goToPage(currentPage + 1)}
 disabled={currentPage === totalPages}
 className={`${btnBase} ${btnSize} ${btnIdle}`}
 aria-label={t('jobBoard.pagination.next')}
 >
 <ChevronRight className="w-4 h-4" />
 </button>

 {/* Last page */}
 <button
 type="button"
 onClick={() => goToPage(totalPages)}
 disabled={currentPage === totalPages}
 className={`${btnBase} ${btnSize} ${btnIdle}`}
 aria-label={t('jobBoard.pagination.last') || 'Last page'}
 >
 <ChevronsRight className="w-4 h-4" />
 </button>
 </nav>
 );
 };

 const jobBoardReturnCanton = resolveJobBoardReturnCanton(selectedJob, initialJobSlug, initialFilterCanton);
 const jobBoardListPath = buildPath({
 activeTab: 'job-board' as any,
 ...(jobBoardReturnCanton ? { jobBoardCanton: jobBoardReturnCanton } : {}),
 }, locale);

 const backToList = () => {
 Analytics.trackSelectContent('job_board_back_to_list', 'job-board');
 // Always use deterministic SPA navigation instead of history.back().
 // history.back() is unsafe for direct-entry pages (e.g. from Google) where
 // the previous history entry may be about:blank or an external page.
 onJobRouteChange?.(undefined, jobBoardReturnCanton);
 };

 const recordJobApplicationIntent = (job: JobListing, surface: string): Promise<boolean> => {
  const rawMode = (job as { applyMode?: string }).applyMode;
  const applicationMode = rawMode === 'in_house' || rawMode === 'forward_email' ? rawMode : 'external';
  return recordApplicationIntent({
   job: {
    id: job.id,
    slug: job.slug,
    slugByLocale: job.slugByLocale,
    companyKey: job.companyKey,
    title: sanitizeJobTitle(jobDisplayTitle(job)),
   },
   applicationMode,
   origin: typeof window !== 'undefined' ? window.location.pathname : '/',
   surface,
   consentText: t('jobBoard.applicationIntentConsent'),
   authEmail: getAuthEmail(authUser),
   authUser,
  });
 };

  const trackPublisherApplySignals = (
  job: JobListing,
  contentType: string,
  ): string => {
  const eventId = createPublisherApplyEventId();
 Analytics.trackJobApplicationStep({ jobId: String(job.id), jobSlug: job.slugByLocale?.it || job.slug || '', employerKey: job.companyKey || undefined }, 'apply_click');
 Analytics.trackEvent('select_content', {
 content_type: contentType,
 item_id: `${job.company}_${job.title}`,
 emission_id: eventId,
 });
 Analytics.trackEvent('job_apply', {
 ...buildJobApplyAttributionParams(job),
 is_sponsored: job.featured ? 'sponsored' : 'free',
 emission_id: eventId,
 });
 return eventId;
 };

 const redirectExternalApplication = async (
  job: JobListing,
  surface: string,
  _trackHandoff: boolean,
  extraParams: Record<string, string> = {},
 ) => {
  const applyDestination = buildReferralUrl(job);
  if (!applyDestination) {
   Analytics.trackJobApplicationStep({ jobId: String(job.id), jobSlug: job.slugByLocale?.it || job.slug || '', employerKey: job.companyKey || undefined }, 'handoff_error');
   return;
  }
  trackAssistedApplicationEvent(
   'external_apply_redirected',
   { ...assistedApplicationJobContext(job, assistedApplicationVariant), surface, ...extraParams },
  );
  try {
   window.open(applyDestination, '_blank', 'noopener,noreferrer');
  } catch {
   Analytics.trackJobApplicationStep({ jobId: String(job.id), jobSlug: job.slugByLocale?.it || job.slug || '', employerKey: job.companyKey || undefined }, 'handoff_error');
   setAuthError(t('jobBoard.authFailed'));
   return;
  }
  Analytics.trackJobApplyHandoff(job, applyDestination, { surface, emissionId: createPublisherApplyEventId() });
  // Mutate the page in the same tick as the hand-off — the confirmation is the
  // user-visible receipt AND the DOM change that makes this click non-dead.
  setAppliedJobId(job.id);
 };

 const handleAssistedExternal = () => {
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  const job = assistedApplicationJob;
  if (!job) return;
  trackAssistedApplicationEvent(
   'assisted_application_choose_external',
   assistedApplicationJobContext(job, assistedApplicationVariant),
  );
  if (!invalidateAssistedCheckout()) return;
  setAssistedApplicationJob(null);
  void redirectExternalApplication(
   job,
   assistedApplicationVariant === 'rewarded_ad' ? 'rewarded_application_fallback' : 'assisted_application_offer',
   true,
  );
 };

 const handleRewardedApplicationContinue = (): Promise<boolean> => {
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return Promise.resolve(false);
  const job = rewardedApplicationJob;
  if (!job) return Promise.resolve(true);
  // The offer calls this after Google's reward only while the page holds a
  // click's activation (at once, or from its "open" button), so the employer
  // opens in a new tab and the visitor keeps the site (owner decision
  // 2026-09-29). The offer stays mounted until that tab takes the foreground:
  // a popup blocked despite the activation brings its "open" card back.
  const opened = watchNewTabOpened();
  const directReason = rewardedDirectHandoffReasonRef.current;
  if (rewardedExitCountedRef.current) {
   // The "open" card after a blocked tab: the first attempt counted this
   // exit, so the retry only opens the employer.
   const destination = buildReferralUrl(job);
   if (destination) window.open(destination, '_blank', 'noopener,noreferrer');
  } else if (rewardedApplicationOpenCardOnly) {
   // A resumed click whose access was granted before the reload, or a held tap.
   void redirectExternalApplication(job, openCardSurfaceRef.current, false);
  } else if (directReason !== null) {
   // The "open" card of a direct hand-off that had no click's activation
   // left: nothing was counted when the card appeared, this click is the exit.
   void redirectExternalApplication(job, 'rewarded_application_inline_unavailable', false, {
    handoff: 'direct_external',
    reason: directReason,
   });
  } else {
   void redirectExternalApplication(job, 'rewarded_application_inline_completed', true, {
    handoff: 'rewarded_granted',
   });
  }
  rewardedExitCountedRef.current = true;
  return opened.then((ok) => {
   if (ok) setRewardedApplicationJob(null);
   return ok;
  });
 };

 // Only a fresh page load can hold the Offerwall for this click (see
 // services/offerwallRecovery.ts): the offer has set the resume marker, and
 // the effect after handleApply reopens the same click once the page is back.
 // The application intent recorded by the click is given a moment to land
 // before the page unloads.
 const handleRewardedApplicationReload = () => {
  const job = rewardedApplicationJob;
  if (!job) return;
  const pendingIntent = applicationIntentSyncRef.current;
  const intentSettled = pendingIntent?.jobId === String(job.id)
   ? Promise.race([
    pendingIntent.promise.then(() => undefined, () => undefined),
    new Promise<void>((resolve) => { window.setTimeout(resolve, 1500); }),
   ])
   : Promise.resolve();
  void intentSettled.then(() => window.location.reload());
 };

 const handleRewardedApplicationUnavailable = (
  reason: string,
  info?: RewardedOfferUnavailableInfo,
 ): Promise<RewardedDirectHandoffOutcome> | undefined => {
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  const job = rewardedApplicationJob;
  if (!job) return;
  // The Offerwall and its GPT fallback could not LOAD, or the visitor refused
  // the ad (ads refused in the CMP, consent message unanswered, Offerwall
  // closed without its reward): when enabled, the same click opens the paid
  // offer, whose free external button opens the employer in a new tab. A
  // visitor who already saw the paid choice before the Offerwall and took the
  // free path gets no second paid offer (owner decision 2026-10-03).
  if (offerwallPaidFallbackEnabled && shouldOfferPaidFallback(reason) && !info?.paidOfferShown) {
   const resumedJobId = assistedResumeJobRef.current;
   if (!invalidateAssistedCheckout()) return;
   setRewardedApplicationJob(null);
   // Not a close: an offer reopened after the sign-in still asks for its order.
   assistedResumeJobRef.current = resumedJobId;
   setAssistedOfferSource('offerwall_fallback');
   setAssistedApplicationJob(job);
   trackAssistedApplicationEvent('offerwall_paid_fallback_offered', {
    ...assistedApplicationJobContext(job, assistedApplicationVariant),
    reason,
    price_eur_cents: ASSISTED_APPLICATION_PRICE_EUR_CENTS,
   });
   return;
  }
  // Paid fallback off, or an ineligible run (bots, non-production hosts): the
  // offer has already tracked the technical detail, and the visitor goes to the
  // employer, always in a new tab (owner decision 2026-09-29).
  rewardedDirectHandoffReasonRef.current = reason;
  // No click's activation left (a late outcome, such as the Offerwall appear
  // timeout): the browser would block the tab, so the offer's "open" card asks
  // for the click, and that click counts the exit.
  if (!hasTransientUserActivation()) return Promise.resolve('needs_click');
  // Inside a click's activation the employer opens at once. The offer stays
  // mounted until that tab takes the foreground: a popup blocked anyway brings
  // the offer's "open" card, whose click retries the same hand-off, so the
  // visitor never loses the employer silently (PR #10366 review). Watch before
  // window.open: the new tab can hide the page at once.
  rewardedExitCountedRef.current = true;
  const opened = watchNewTabOpened();
  void redirectExternalApplication(job, 'rewarded_application_inline_unavailable', true, {
   handoff: 'direct_external',
   reason,
  });
  return opened.then((ok) => {
   if (ok) setRewardedApplicationJob(null);
   return ok;
  });
 };

 // «Candidatura spontanea»: the job of a channel enters the same paid offer an ordinary job uses (it never joins the list).
 const handleSpontaneousApply = (job: Record<string, unknown>) => {
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  if (!spontaneousOfferAvailable) return;
  if (!invalidateAssistedCheckout()) return;
  setAssistedOfferSource('spontaneous');
  applicationOfferOpenRef.current = true;
  setAssistedApplicationJob(job as unknown as JobListing);
 };

 const handleAssistedPaid = () => {
  const job = assistedApplicationJob;
  if (!job || !assistedOfferAvailable) return;
  return startAssistedCheckout(job);
 };

 // Signed in with a real account: the only visitor an order is opened for.
 const assistedAccountUser = authUser?.getIdToken && authUser?.isAnonymous !== true ? authUser : null;

 // «Accedi e paga»: the tap is the choice to pay. Google signs in on the spot and the board, remounted with
 // the account, reopens this offer; the email way in only when Google fails or refuses.
 const signInForAssistedCheckout = async (job: JobListing, extra: Record<string, unknown> = {}) => {
  if (assistedSignInRef.current) return;
  assistedSignInRef.current = true;
  setAssistedSignInBusy(true);
  const option = assistedPayOptionRef.current;
  assistedPaidChosenRef.current = true;
  trackAssistedApplicationEvent('assisted_application_choose_paid', {
   ...assistedApplicationJobContext(job, assistedApplicationVariant),
   ...extra,
   ...(isSpontaneousJob(job) ? { source: 'spontaneous' } : {}),
   price_eur_cents: option === 'now' ? ASSISTED_APPLICATION_PRICE_EUR_CENTS : ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
   payment_option: option,
  });
  const source: AssistedCheckoutResumeSource = assistedApplicationJob ? assistedOfferSource : 'rewarded';
  saveAssistedCheckoutAuthResume(String(job.id), {
   source,
   ...(option === 'on_submission' ? { paymentOption: option } : {}),
   ...(isSpontaneousJob(job) ? { job } : {}),
  });
  const outcome = await signInWithGoogleInPlace(onGoogleAuthRequired);
  assistedSignInRef.current = false;
  setAssistedSignInBusy(false);
  if (outcome === 'failed') onRequireAuth?.();
  else if (outcome === 'cancelled') clearAssistedCheckoutAuthResume();
 };

 // Coming back from Google's page without signing in can restore this page as it was (back-forward cache).
 useEffect(() => {
  const release = (event: PageTransitionEvent) => {
   if (!event.persisted) return;
   assistedSignInRef.current = false;
   setAssistedSignInBusy(false);
  };
  window.addEventListener('pageshow', release);
  return () => window.removeEventListener('pageshow', release);
 }, []);

 // The paid offer's checkout, from the assisted-application offer or from the
 // paid choice the rewarded offer shows before the Offerwall (`trigger`).
 // `initiation` says whether the candidate asked (`trigger` cannot: the retry reuses the automatic ones).
 const startAssistedCheckout = async (job: JobListing, extra: Record<string, unknown> = {}, initiation: AssistedCheckoutInitiation = 'explicit') => {
  if (assistedCheckoutBusy || assistedCheckoutInFlightRef.current
   || (sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatusRef.current !== 'idle')) return;
  setSumUpPaymentDismissed(false);
  setExitQuestionRequested(false);
  setSumUpPaymentExpiredCheckoutId(null);
  setCardSetupExpiredCheckoutId(null);
  clearSumUpPaymentResponseTimeout();
  const requestVersion = ++assistedCheckoutRequestVersionRef.current;
  sumUpPaymentRecoveryRequestRef.current += 1;
  sumUpPaymentSubmissionLockRef.current = false;
  updateSumUpPaymentRecoveryStatus('idle');
  advanceSumUpPaymentWidgetResetKey();

  const isCurrentRequest = () => assistedCheckoutRequestVersionRef.current === requestVersion;
  // Only an existing session is restored. Without an account an automatic start does nothing at all (the
  // offer shows «Accedi e paga» instead of the form) and a tap signs in.
  let user: any | null = assistedAccountUser;
  if (!user) {
   // Known to have no session: Google opens inside the tap, before any await (a late popup is blocked).
   if (initiation === 'explicit' && !authLoading) return signInForAssistedCheckout(job, extra);
   user = await restoreAssistedApplicationSession().catch(() => null);
   if (!isCurrentRequest()) return;
   if (!user?.getIdToken) {
    if (initiation === 'explicit') await signInForAssistedCheckout(job, extra);
    return;
   }
  }
  const trigger = typeof extra.trigger === 'string' ? extra.trigger : '';
  const isSheetRetry = trigger === 'offerwall_first_retry';
  const isBoardCheckout = trigger === OFFERWALL_FIRST_UNIFIED_TRIGGER;
  const isUnifiedCheckoutStart = isUnifiedCheckoutStartTrigger(trigger);
  const checkoutEventContext = {
   ...assistedApplicationJobContext(job, assistedApplicationVariant),
   ...extra,
   ...(isSpontaneousJob(job) ? { source: 'spontaneous' } : {}),
   price_eur_cents: ASSISTED_APPLICATION_PRICE_EUR_CENTS,
   // The order is always opened as the immediate-payment one; a registered card is a later step on the same order.
   payment_option: 'now' as const,
  };
  assistedCheckoutInFlightRef.current = true;
  void preloadSumUpPaymentWidget(
   assistedApplicationPaymentProviderReady && assistedApplicationPaymentProvider === 'sumup' ? 'sumup' : undefined,
  );
  setAssistedCheckoutBusy(true);
  assistedPaymentStartedRef.current = false;
  assistedCheckoutTimingRef.current = { requestVersion, startedAt: performance.now(), functionMs: null };
  setAssistedCheckoutError(null);
  if (!isSheetRetry) setSumUpPayment(null);
  setAssistedCheckoutRedirect(null);
  const reopenedAfterSignIn = assistedResumeJobRef.current === String(job.id);
  if (reopenedAfterSignIn) assistedResumeJobRef.current = null;
  const checkoutResumed = consumeAssistedCheckoutAuthResume(String(job.id)) || reopenedAfterSignIn;
  // A resumed checkout is the one the candidate asked for before signing in; `choose_paid` went out then.
  const startedBy: AssistedCheckoutInitiation = checkoutResumed ? 'explicit' : initiation;
  if (!isUnifiedCheckoutStart && !isSheetRetry && !checkoutResumed) {
   assistedPaidChosenRef.current = true;
   trackAssistedApplicationEvent('assisted_application_choose_paid', checkoutEventContext);
  }
  if (checkoutResumed) {
   trackAssistedApplicationEvent(
    'checkout_resumed',
    checkoutEventContext,
   );
  }
  try {
   const currentPath = `${window.location.origin}${window.location.pathname}`;
   const functionStartedAt = performance.now();
   const checkoutInput: AssistedApplicationCheckoutInput = {
    jobId: String(job.id),
    companyId: String(job.companyKey || job.company || 'unknown'),
    jobUrl: String(job.url || job.applyUrl || ''),
    companyName: String(job.company || ''),
    jobTitle: sanitizeJobTitle(jobDisplayTitle(job)),
    companyLogo: assistedApplicationCompanyLogo(job),
    companyKey: String(job.companyKey || '').trim() || null,
    location: String(job.location || job.addressLocality || '').trim() || null,
    canton: String(job.canton || '').trim() || null,
    contract: String(job.contract || '').trim() || null,
    salaryMin: Number.isFinite(Number(job.salaryMin)) ? Number(job.salaryMin) : null,
    salaryMax: Number.isFinite(Number(job.salaryMax)) ? Number(job.salaryMax) : null,
    salarySource: job.salarySource || null,
    salaryCurrency: String(job.currency || job.baseSalary?.currency || '').trim() || null,
    baseSalary: job.baseSalary || null,
    postedDate: String(job.postedDate || job.datePosted || '').trim() || null,
    firstSeenAt: String(job.firstSeenAt || '').trim() || null,
    sector: String(job.sector || '').trim() || null,
    category: String(job.category || '').trim() || null,
    ...spontaneousCheckoutFields(job),
    experimentVariant: assistedApplicationVariant === 'assisted_application' || isSpontaneousJob(job)
     ? 'assisted_application' : 'offerwall_fallback',
    copyVariant: assistedApplicationCopyVariant,
    ...(isBoardCheckout ? { trigger: OFFERWALL_FIRST_UNIFIED_TRIGGER } : {}),
    ...(!isBoardCheckout && assistedApplicationLayoutExperimentActive ? { layoutVariant: assistedApplicationLayoutVariant } : {}),
    ...(priceExperimentShown ? { priceVariant: assistedApplicationPriceVariant } : {}),
    successUrl: currentPath,
    cancelUrl: currentPath,
   };
   const result: AssistedApplicationCheckoutResult = await createAssistedApplicationCheckout(
    { ...checkoutInput, checkoutInitiation: startedBy },
    user,
   );
   if (!isCurrentRequest()) return;
   if (assistedCheckoutTimingRef.current?.requestVersion === requestVersion) {
    assistedCheckoutTimingRef.current.functionMs = Math.round(performance.now() - functionStartedAt);
   }
   if ('resumePaidOrder' in result && result.resumePaidOrder === true) {
    checkoutNavigationStartedRef.current = true;
    assistedCheckoutInFlightRef.current = false;
    setAssistedCheckoutBusy(false);
    setSumUpPaymentBusy(false);
    window.location.assign(result.url);
    return;
   }
   const amountCents = result.amountCents ?? ASSISTED_APPLICATION_PRICE_EUR_CENTS;
   const orderEventContext = { ...checkoutEventContext, price_eur_cents: amountCents };
   trackAssistedApplicationEvent('checkout_started', { ...orderEventContext, details: startedBy === 'auto' ? 'auto' : 'tap' });
   if (result.paymentProvider === 'sumup') {
    assistedCheckoutInFlightRef.current = false;
    setAssistedCheckoutBusy(false);
    setSumUpPaymentBusy(false);
    setSumUpPayment({
     jobId: String(job.id),
     requestVersion,
     checkoutId: result.checkoutId,
     orderId: result.orderId,
     successUrl: currentPath,
     choiceCounted: !isUnifiedCheckoutStart || checkoutResumed,
     amountCents,
     initiation: startedBy,
     input: checkoutInput,
     user,
     eventContext: orderEventContext,
    });
    return;
   }
   if (unifiedAssistedCheckout || isUnifiedCheckoutStart) {
    assistedCheckoutInFlightRef.current = false;
    setAssistedCheckoutBusy(false);
    setSumUpPaymentBusy(false);
    setAssistedCheckoutRedirect({ jobId: String(job.id), url: result.url, amountCents });
    return;
   }
   assistedCheckoutInFlightRef.current = false;
   setAssistedCheckoutBusy(false);
   checkoutNavigationStartedRef.current = true;
   window.location.assign(result.url);
  } catch (error) {
   if (!isCurrentRequest()) return;
   assistedCheckoutInFlightRef.current = false;
   setAssistedCheckoutBusy(false);
   const errorCode = getAssistedApplicationCheckoutErrorCode(error);
   const checkoutError = error as AssistedApplicationCheckoutError;
   if (errorCode === 'application_concierge_proposal_already_accepted'
    && checkoutError.details?.serviceId
    && checkoutError.details.childApplicationId) {
    window.location.assign(conciergeServiceHref(checkoutError.details.serviceId, locale, checkoutError.details.childApplicationId));
    return;
   }
   const missingRequirement = errorCode === 'assisted_application_incompatible'
    ? checkoutError.details?.gaps?.[0]?.requirement || checkoutError.details?.gaps?.[0]?.quote
    : '';
   const spontaneousErrorKey = isSpontaneousJob(job) ? spontaneousCheckoutErrorKey(errorCode) : null;
   setAssistedCheckoutError(missingRequirement
    ? `${t('jobBoard.assisted.fitBlocked')} ${missingRequirement}`
    : t(spontaneousErrorKey || 'jobBoard.assisted.checkoutError'));
   const failureReason = errorCode === 'assisted_application_auth_required'
    ? 'auth_required'
    : 'session_creation_failed';
   trackAssistedApplicationEvent(
    'checkout_failed',
    {
     ...checkoutEventContext,
     reason: failureReason,
     error_code: errorCode,
     details: getAssistedPaymentResponseShape(error),
    },
   );
   // The sign-in page is never pushed on someone who has not tapped anything.
   if (failureReason === 'auth_required' && startedBy === 'explicit') {
    saveAssistedCheckoutAuthResume(String(job.id), {
     source: assistedApplicationJob ? assistedOfferSource : 'rewarded',
     ...(isSpontaneousJob(job) ? { job } : {}),
    });
    onRequireAuth?.();
   }
  }
 };

 const startBoardCheckout = (job: JobListing, initiation: AssistedCheckoutInitiation = 'explicit') => {
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  // Asked for, it is the choice to pay, even before anything is submitted or while a start is under way.
  if (initiation === 'explicit') assistedPaidChosenRef.current = true;
  return startAssistedCheckout(job, { trigger: OFFERWALL_FIRST_UNIFIED_TRIGGER }, initiation);
 };

 const autoStartBoardCheckout = (job: JobListing) => {
  if (assistedCheckoutBusy || assistedCheckoutInFlightRef.current
   || sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle'
   || sumUpPayment?.jobId === String(job.id)
   || assistedCheckoutRedirect?.jobId === String(job.id)) return;
  const key = `${String(job.id)}:${authUser?.uid || 'anonymous'}`;
  if (boardCheckoutAutoStartRef.current === key) return;
  boardCheckoutAutoStartRef.current = key;
  assistedOfferOpenedAtRef.current = { jobId: String(job.id), at: performance.now() };
  void startBoardCheckout(job, 'auto');
 };

 useEffect(() => {
  if (boardFallbackSingleScreen && assistedApplicationJob) {
   autoStartBoardCheckout(assistedApplicationJob);
  } else if (!rewardedApplicationJob) {
   boardCheckoutAutoStartRef.current = null;
  }
 }, [boardFallbackSingleScreen, assistedApplicationJob, rewardedApplicationJob, autoStartBoardCheckout]);

 useEffect(() => {
  if (!assistedApplicationJob) {
   unifiedCheckoutAutoStartRef.current = null;
   return;
  }
  const assistedJobId = String(assistedApplicationJob.id);
  if (
   !unifiedAssistedCheckout
   || !assistedOfferAvailable
   || assistedCheckoutBusy
   || sumUpPayment?.jobId === assistedJobId
   || assistedCheckoutRedirect?.jobId === assistedJobId
  ) return;
  const autoStartKey = `${String(assistedApplicationJob.id)}:${authUser?.uid || 'anonymous'}`;
  if (unifiedCheckoutAutoStartRef.current === autoStartKey) return;
  unifiedCheckoutAutoStartRef.current = autoStartKey;
  void startAssistedCheckout(assistedApplicationJob, { trigger: 'unified_checkout_open' }, 'auto');
 }, [
  assistedApplicationJob,
  assistedCheckoutBusy,
  assistedOfferAvailable,
  authUser?.uid,
  startAssistedCheckout,
  assistedCheckoutRedirect,
  sumUpPayment,
  unifiedAssistedCheckout,
 ]);

 // When the offer opens: the time base of `assisted_application_checkout_ready`, and the fit of the CV
 // to the posting, asked in parallel with the checkout (which no longer waits for the AI). An
 // `incompatible` verdict removes the payment form only while no payment has started.
 useEffect(() => {
  if (!assistedApplicationJob) {
   assistedOfferOpenedAtRef.current = null;
   assistedFitRequestedRef.current = null;
   return;
  }
  if (assistedOfferOpenedAtRef.current?.jobId !== String(assistedApplicationJob.id)) {
   assistedOfferOpenedAtRef.current = { jobId: String(assistedApplicationJob.id), at: performance.now() };
  }
  if (!assistedOfferAvailable || !authUser?.getIdToken) return;
  const job = assistedApplicationJob;
  // A spontaneous application has no posting to compare the CV with.
  if (isSpontaneousJob(job)) return;
  const fitKey = `${String(job.id)}:${authUser.uid || 'anonymous'}`;
  if (assistedFitRequestedRef.current === fitKey) return;
  assistedFitRequestedRef.current = fitKey;
  void checkAssistedApplicationFit({
   jobId: String(job.id),
   jobUrl: String(job.url || job.applyUrl || ''),
   jobTitle: sanitizeJobTitle(jobDisplayTitle(job)),
   companyName: String(job.company || ''),
  }, authUser).then((verdict) => {
   if (assistedFitRequestedRef.current !== fitKey) return;
   if (!shouldReplacePaymentWithFitVerdict(verdict.status, assistedPaymentStartedRef.current)) return;
   assistedCheckoutRequestVersionRef.current += 1;
   assistedCheckoutInFlightRef.current = false;
   setAssistedCheckoutBusy(false);
   setSumUpPayment(null);
   setSumUpPaymentBusy(false);
   setAssistedCheckoutRedirect(null);
   const requirement = verdict.gaps[0]?.requirement || verdict.gaps[0]?.quote;
   setAssistedCheckoutError(requirement
    ? `${t('jobBoard.assisted.fitBlocked')} ${requirement}`
    : t('jobBoard.assisted.checkoutError'));
   trackAssistedApplicationEvent('checkout_failed', {
    ...assistedApplicationJobContext(job, assistedApplicationVariant),
    price_eur_cents: openOrderAmountRef.current ?? ASSISTED_APPLICATION_PRICE_EUR_CENTS,
    reason: 'fit_incompatible_before_payment',
    error_code: 'assisted_application_incompatible',
   });
  });
 }, [assistedApplicationJob, assistedOfferAvailable, authUser]);

 // Warm the paid path while the detail is idle, including when it is the fallback for the ad.
 const warmAssistedCheckout = useCallback(() => {
  if (!selectedJob || !isExternalApplicationJob(selectedJob) || shouldBypassAssistedApplicationExperiment
   || conciergeAction.active) return;
  const rewarded = assistedApplicationVariant === 'rewarded_ad' && authResolved && hasAccess
   && !killSwitches.rewardedApplicationAd && getRewardedApplicationAccessExpiresAt() === null;
  if (assistedApplicationVariant !== 'assisted_application' && !rewarded) return;

  if (rewarded) void import('@/components/community/RewardedApplicationOffer').catch(() => undefined);
  if (rewarded && !offerwallPaidFallbackEnabled) return;
  void import('@/components/community/AssistedApplicationOffer').catch(() => undefined);
  warmAssistedApplicationCheckout();
  if (!authUser?.getIdToken) void preloadAssistedApplicationAuth().catch(() => undefined);
  if (assistedApplicationPaymentProviderReady && assistedApplicationPaymentProvider === 'sumup') {
   void preloadSumUpPaymentWidget('sumup');
  }
 }, [
  assistedApplicationPaymentProvider,
  assistedApplicationPaymentProviderReady,
  assistedApplicationVariant,
  authResolved,
  authUser,
  conciergeAction.active,
  hasAccess,
  killSwitches.rewardedApplicationAd,
  offerwallPaidFallbackEnabled,
  selectedJob,
  shouldBypassAssistedApplicationExperiment,
 ]);
 useEffect(() => {
  if (!isJobDetailView || !selectedJob) return undefined;
  const idleWindow = window as Window & {
   requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
   cancelIdleCallback?: (handle: number) => void;
  };
  if (typeof idleWindow.requestIdleCallback === 'function') {
   const handle = idleWindow.requestIdleCallback(warmAssistedCheckout, { timeout: 4000 });
   return () => idleWindow.cancelIdleCallback?.(handle);
  }
  const timer = window.setTimeout(warmAssistedCheckout, 1500);
  return () => window.clearTimeout(timer);
 }, [isJobDetailView, selectedJob?.id, warmAssistedCheckout]);

 const retryUnifiedCheckout = () => {
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  const boardJob = boardFallbackSingleScreen ? assistedApplicationJob : boardSingleScreen ? rewardedApplicationJob : null;
  if (boardJob) {
   void startBoardCheckout(boardJob);
   return;
  }
  const sheetJob = sumUpSheetCheckout && (rewardedApplicationJob || assistedApplicationJob);
  if (sheetJob) {
   void startAssistedCheckout(sheetJob, { trigger: 'offerwall_first_retry' });
   return;
  }
  const job = assistedApplicationJob;
  if (!job || !assistedOfferAvailable || assistedCheckoutBusy) return;
  setSumUpPayment(null);
  setSumUpPaymentBusy(false);
  void startAssistedCheckout(job, { trigger: 'unified_checkout_retry' });
 };

 const activeCheckoutJobId = String(assistedApplicationJob?.id || rewardedApplicationJob?.id || '');
 const activeSumUpPayment = sumUpPayment?.jobId === activeCheckoutJobId ? sumUpPayment : null;
 const activeCheckoutRedirect = assistedCheckoutRedirect?.jobId === activeCheckoutJobId ? assistedCheckoutRedirect : null;

 const isCurrentAssistedCardWidget = useCallback((widgetContext?: {
  option: AssistedApplicationPaymentOption;
  checkoutId: string;
  widgetResetKey: number;
  directPayment?: boolean;
 }) => {
  if (!activeSumUpPayment || activeSumUpPayment.requestVersion !== assistedCheckoutRequestVersionRef.current) return false;
  if (!widgetContext) return true;
  if ((!widgetContext.directPayment && widgetContext.option !== assistedPayOptionRef.current)
    || widgetContext.widgetResetKey !== sumUpPaymentWidgetResetKeyRef.current) return false;
  const expectedCheckoutId = widgetContext.directPayment ? activeSumUpPayment.checkoutId : widgetContext.option === 'on_submission'
   ? cardSetup?.orderId === activeSumUpPayment.orderId ? cardSetup.checkoutId : ''
   : activeSumUpPayment.checkoutId;
  return widgetContext.checkoutId === expectedCheckoutId;
 }, [activeSumUpPayment, cardSetup]);

 const closeSumUpPayment = useCallback(() => {
  if (sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatusRef.current !== 'idle') {
   setSumUpPaymentDismissed(true);
   setSumUpPaymentBusy(false);
   return;
  }
  if (sumUpPaymentBusy) return;
  const eligible = !hasUnresolvedPayment() && !rewardedApplicationFreeChosen;
  if (invalidateAssistedCheckout() && eligible) setExitQuestionRequested(true);
 }, [hasUnresolvedPayment, invalidateAssistedCheckout, sumUpPaymentBusy, rewardedApplicationFreeChosen]);

 // The payment of the order is under way or done: back to the order page, which waits for the server to
 // record it (the webhook), not for this callback.
 const completeSumUpOrder = useCallback((payment: NonNullable<typeof sumUpPayment>) => {
  clearSumUpPaymentResponseTimeout();
  sumUpPaymentRecoveryRequestRef.current += 1;
  sumUpPaymentSubmissionLockRef.current = true;
  updateSumUpPaymentRecoveryStatus('idle');

  setSumUpPaymentBusy(true);
  const returnUrl = new URL(payment.successUrl, window.location.origin);
  returnUrl.searchParams.set('assisted_application_order_id', payment.orderId);
  window.location.assign(returnUrl.toString());
 }, [clearSumUpPaymentResponseTimeout, updateSumUpPaymentRecoveryStatus]);

 // The candidate sent a payment from the form: our button (`button`), or a key inside SumUp's widget, such
 // as Apple Pay or Google Pay, seen only through its answer (`widget`).
 const reportAssistedPaymentChoice = useCallback((seenBy: 'button' | 'widget') => {
  const payment = activeSumUpPayment;
  if (!payment) return;
  assistedPaidChosenRef.current = true;
  // An order the offer opened by itself becomes one the candidate asked for. The answer is ignored: the
  // form on screen stays the same.
  if (payment.initiation === 'auto' && !assistedPromotedOrdersRef.current.has(payment.orderId)) {
   assistedPromotedOrdersRef.current.add(payment.orderId);
   void createAssistedApplicationCheckout({ ...payment.input, checkoutInitiation: 'explicit' }, payment.user)
    .catch(() => { assistedPromotedOrdersRef.current.delete(payment.orderId); });
  }
  if (payment.choiceCounted) return;
  if (seenBy === 'widget' && assistedChoiceReportedRef.current.has(payment.checkoutId)) return;
  assistedChoiceReportedRef.current.add(payment.checkoutId);
  trackAssistedApplicationEvent('assisted_application_choose_paid', {
   ...payment.eventContext,
   ...assistedApplicationPriceEventContext,
   payment_provider: 'sumup',
   payment_option: assistedPayOption,
   price_eur_cents: assistedPayOption === 'now' ? payment.amountCents : openOrderLaterAmountCents ?? ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  });
 }, [activeSumUpPayment, assistedPayOption, openOrderLaterAmountCents, priceExperimentShown, assistedApplicationPriceVariant]);

 const handleSumUpResponse = useCallback((type: string, body: unknown, widgetContext?: {
  option: AssistedApplicationPaymentOption;
  checkoutId: string;
  widgetResetKey: number;
  directPayment?: boolean;
 }) => {
  if (!activeSumUpPayment || !isCurrentAssistedCardWidget(widgetContext)) return;
  if (type === 'invalid' && (sumUpSheetCheckout || boardSingleScreen)) setSumUpPaymentBusy(false);
  if (type === 'invalid') {
   clearSumUpPaymentResponseTimeout();
   sumUpPaymentRecoveryRequestRef.current += 1;
   // Keep the order-level lock pending so a remounted panel, changed option, or re-entry cannot
   // inherit the acknowledged marker. The current panel alone may reuse it after native invalid.
   sumUpPaymentSubmissionLockRef.current = true;
   updateSumUpPaymentRecoveryStatus('pending');
   setSumUpPaymentBusy(false);

   const responseReason = getAssistedApplicationSumUpResponseReason(body);
   trackAssistedApplicationEvent('checkout_invalid', {
    ...activeSumUpPayment.eventContext,
    payment_provider: 'sumup',
    payment_option: assistedPayOption,
    reason: responseReason === 'unknown' ? 'invalid_fields' : responseReason,
   });
  }
  if (type === 'timeout') {
   clearSumUpPaymentResponseTimeout();
   updateSumUpPaymentRecoveryStatus('pending');

   setSumUpPaymentBusy(false);
   trackAssistedApplicationEvent('checkout_failed', {
    ...activeSumUpPayment.eventContext,
    payment_provider: 'sumup',
    payment_option: assistedPayOption,
    reason: 'no_response',
   });
   return;
  }
  if (isAssistedPaymentStartedResponse(type)) {
   if (!sumUpPaymentSubmissionLockRef.current) {
    sumUpPaymentSubmissionLockRef.current = true;
    updateSumUpPaymentRecoveryStatus('checking');
    setSumUpPaymentBusy(true);
    clearSumUpPaymentResponseTimeout();
    const requestVersion = activeSumUpPayment.requestVersion;
    sumUpPaymentResponseTimeoutRef.current = window.setTimeout(() => {
     sumUpPaymentResponseTimeoutRef.current = null;
     if (!sumUpPaymentSubmissionLockRef.current || assistedCheckoutRequestVersionRef.current !== requestVersion) return;
     updateSumUpPaymentRecoveryStatus('pending');
     setSumUpPaymentBusy(false);
     setAssistedCheckoutError(t('jobBoard.assisted.checkoutError'));
     trackAssistedApplicationEvent('checkout_failed', {
      ...activeSumUpPayment.eventContext,
      payment_provider: 'sumup',
      reason: 'no_response',
     });
    }, 60_000);
   }
   assistedPaymentStartedRef.current = true;
   reportAssistedPaymentChoice('widget');
  }
  if (type === 'success') {
   clearSumUpPaymentResponseTimeout();
   // SumUp's callback is the client-side completion signal. The destination
   // page remains locked until the server webhook marks this order as paid
   // (or, for a registered card, as authorized).
   completeSumUpOrder(activeSumUpPayment);
   return;
  }
  if (type === 'fail' || type === 'error') {
   clearSumUpPaymentResponseTimeout();
   sumUpPaymentRecoveryRequestRef.current += 1;
   sumUpPaymentSubmissionLockRef.current = true;
   updateSumUpPaymentRecoveryStatus('pending');

   setSumUpPaymentBusy(false);
   setAssistedCheckoutError(t('jobBoard.assisted.checkoutError'));
   const responseReason = getAssistedApplicationSumUpResponseReason(body);
   trackAssistedApplicationEvent('checkout_failed', {
    ...activeSumUpPayment.eventContext,
    payment_provider: 'sumup',
    payment_option: assistedPayOption,
    reason: responseReason === 'payment_cancelled'
     ? 'payment_cancelled'
     : type === 'fail' ? 'payment_failed' : 'payment_error',
   });
  }
 }, [activeSumUpPayment, assistedPayOption, boardSingleScreen, clearSumUpPaymentResponseTimeout, completeSumUpOrder, isCurrentAssistedCardWidget, reportAssistedPaymentChoice, sumUpSheetCheckout, t, updateSumUpPaymentRecoveryStatus]);

 const checkSumUpPaymentStatus = useCallback(async () => {
  const payment = activeSumUpPayment;
  if (!payment || !sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current === 'checking') return;
  const recoveryRequest = ++sumUpPaymentRecoveryRequestRef.current;
  const requestVersion = payment.requestVersion;
  const isCurrent = () => sumUpPaymentRecoveryRequestRef.current === recoveryRequest
   && assistedCheckoutRequestVersionRef.current === requestVersion;
  updateSumUpPaymentRecoveryStatus('checking');
  try {
   if (assistedPayOption === 'on_submission') {
    const setup = cardSetup?.orderId === payment.orderId ? cardSetup : null;
    if (!setup) {
     updateSumUpPaymentRecoveryStatus('pending');
     return;
    }
    const result = await verifyAssistedApplicationCardSetup({
     orderId: payment.orderId,
     locale,
     checkoutId: setup.checkoutId,
    }, payment.user);
    if (!isCurrent()) return;
    if (result.orderId !== payment.orderId) {
     updateSumUpPaymentRecoveryStatus('pending');
     return;
    }
    if (result.status === 'authorized') {
     clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'on_submission');
     updateSumUpPaymentRecoveryStatus('idle');
     completeSumUpOrder(payment);
     return;
    }
    if (result.recoveryState === 'pending') {
     updateSumUpPaymentRecoveryStatus('pending');
     return;
    }
    if (result.recoveryState === 'retryable' && result.status === 'pending'
     && result.checkoutId === setup.checkoutId) {
     clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'on_submission');
     setCardSetupExpiredCheckoutId(null);
     sumUpPaymentSubmissionLockRef.current = false;
     setSumUpPaymentDismissed(false);
     updateSumUpPaymentRecoveryStatus('idle');
     setSumUpPaymentBusy(false);
     advanceSumUpPaymentWidgetResetKey();
     setAssistedCheckoutError(null);
     return;
    }
    if (result.status === 'terminal' && result.recoveryState === 'terminal') {
     clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'on_submission');
     setSumUpPaymentDismissed(false);
     setSumUpPaymentBusy(false);
     if (result.terminalStatus === 'EXPIRED') {
      setCardSetupExpiredCheckoutId(setup.checkoutId);
      setCardSetup(null);
      setCardSetupFailed(true);
      setAssistedCheckoutError(null);
     } else {
      setCardSetupExpiredCheckoutId(null);
      setAssistedCheckoutError(t('jobBoard.assisted.paymentProcessing'));
     }
     updateSumUpPaymentRecoveryStatus('pending');
     return;
    }
    updateSumUpPaymentRecoveryStatus('pending');
    return;
   }
   const result = await resumeAssistedApplicationPayment(payment.orderId, payment.user, {
    verifyPaymentStatus: true,
    expectedCheckoutId: payment.checkoutId,
   });
   if (!isCurrent()) return;
   if (result.orderId !== payment.orderId) {
    updateSumUpPaymentRecoveryStatus('pending');
    return;
   }
   if (result.status === 'paid') {
     clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'now');
    updateSumUpPaymentRecoveryStatus('idle');
    completeSumUpOrder(payment);
    return;
   }
   if (result.status === 'pending') {
    updateSumUpPaymentRecoveryStatus('pending');
    return;
   }
   if (result.status === 'terminal' && result.paymentProvider === 'sumup') {
    setSumUpPaymentDismissed(false);
    setSumUpPaymentBusy(false);
    if (result.terminalStatus === 'EXPIRED') {
     setSumUpPaymentExpiredCheckoutId(payment.checkoutId);
     setAssistedCheckoutError(null);
    } else {
     setSumUpPaymentExpiredCheckoutId(null);
     setAssistedCheckoutError(t('jobBoard.assisted.paymentProcessing'));
    }
    updateSumUpPaymentRecoveryStatus('pending');
    return;
   }
   if (result.paymentProvider === 'sumup' && result.status === 'open'
    && result.recoveryState === 'retryable' && result.checkoutId) {
     clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'now');
     setSumUpPaymentExpiredCheckoutId(null);
    setSumUpPayment((previous) => previous?.requestVersion === requestVersion
     ? { ...previous, checkoutId: result.checkoutId as string }
     : previous);
    sumUpPaymentSubmissionLockRef.current = false;
    setSumUpPaymentDismissed(false);
    updateSumUpPaymentRecoveryStatus('idle');
    setSumUpPaymentBusy(false);
    advanceSumUpPaymentWidgetResetKey();
    setAssistedCheckoutError(null);
    return;
   }
   updateSumUpPaymentRecoveryStatus('pending');
  } catch {
   if (!isCurrent()) return;
   // Legacy backend responses and provider-unknown states cannot unlock submit.
   updateSumUpPaymentRecoveryStatus('pending');
  }
 }, [activeSumUpPayment, assistedPayOption, advanceSumUpPaymentWidgetResetKey, cardSetup, clearLocalAssistedApplicationPaymentAttempt, completeSumUpOrder, locale, openOrderLaterAmountCents, t, updateSumUpPaymentRecoveryStatus]);

 const retryExpiredPaymentCheckout = useCallback(async () => {
  const payment = activeSumUpPayment;
  const expiredCheckoutId = sumUpPaymentExpiredCheckoutId;
  if (!payment || !expiredCheckoutId || payment.checkoutId !== expiredCheckoutId
   || sumUpPaymentRecoveryStatusRef.current === 'checking') return;
  const recoveryRequest = ++sumUpPaymentRecoveryRequestRef.current;
  const requestVersion = payment.requestVersion;
  const isCurrent = () => sumUpPaymentRecoveryRequestRef.current === recoveryRequest
   && assistedCheckoutRequestVersionRef.current === requestVersion;
  updateSumUpPaymentRecoveryStatus('checking');
  setSumUpPaymentBusy(true);
  try {
   const result = await resumeAssistedApplicationPayment(payment.orderId, payment.user, {
    verifyPaymentStatus: true,
    retryTerminalCheckout: true,
    expectedCheckoutId: expiredCheckoutId,
   });
   if (!isCurrent()) return;
   if (result.orderId !== payment.orderId) {
    updateSumUpPaymentRecoveryStatus('pending');
    setSumUpPaymentBusy(false);
    return;
   }
   if (result.status === 'paid') {
    clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'now');
    setSumUpPaymentExpiredCheckoutId(null);
    updateSumUpPaymentRecoveryStatus('idle');
    completeSumUpOrder(payment);
    return;
   }
   if (result.status === 'open' && result.paymentProvider === 'sumup'
    && result.recoveryState === 'retryable' && result.checkoutId && result.checkoutId !== expiredCheckoutId) {
    clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'now');
    setSumUpPayment((previous) => previous?.requestVersion === requestVersion
     ? { ...previous, checkoutId: result.checkoutId as string, amountCents: result.amountCents ?? previous.amountCents }
     : previous);
    setSumUpPaymentExpiredCheckoutId(null);
    setSumUpPaymentDismissed(false);
    sumUpPaymentSubmissionLockRef.current = false;
    updateSumUpPaymentRecoveryStatus('idle');
    setSumUpPaymentBusy(false);
    setAssistedCheckoutError(null);
    advanceSumUpPaymentWidgetResetKey();
    return;
   }
   if (result.status === 'terminal' && result.terminalStatus === 'FAILED') {
    setSumUpPaymentExpiredCheckoutId(null);
   }
   updateSumUpPaymentRecoveryStatus('pending');
   setSumUpPaymentBusy(false);
  } catch {
   if (!isCurrent()) return;
   // The same explicit retry is safe to repeat: the server reservation and reference are idempotent.
   updateSumUpPaymentRecoveryStatus('pending');
   setSumUpPaymentBusy(false);
  }
 }, [activeSumUpPayment, advanceSumUpPaymentWidgetResetKey, clearLocalAssistedApplicationPaymentAttempt, completeSumUpOrder, openOrderLaterAmountCents, sumUpPaymentExpiredCheckoutId, updateSumUpPaymentRecoveryStatus]);


 const handleSumUpReady = useCallback((readyOption: AssistedApplicationPaymentOption = assistedPayOption) => {
  if (!activeSumUpPayment || activeSumUpPayment.requestVersion !== assistedCheckoutRequestVersionRef.current) return;
  // Only the selected form is mounted, so readiness belongs to the selected option.
  const registering = readyOption === 'on_submission';
  const reportedCheckoutId = registering
   ? (cardSetup?.orderId === activeSumUpPayment.orderId ? cardSetup.checkoutId : null)
   : activeSumUpPayment.checkoutId;
  if (!reportedCheckoutId) return;
  if (assistedReadyReportedRef.current.has(reportedCheckoutId)) return;
  assistedReadyReportedRef.current.add(reportedCheckoutId);
  const now = performance.now();
  const opened = assistedOfferOpenedAtRef.current;
  const timing = assistedCheckoutTimingRef.current?.requestVersion === activeSumUpPayment.requestVersion
   ? assistedCheckoutTimingRef.current : null;
  trackAssistedApplicationEvent('assisted_application_checkout_ready', {
   ...activeSumUpPayment.eventContext,
   payment_provider: 'sumup',
   payment_option: readyOption,
   // The timings belong to the first form (the immediate-payment checkout); the registration form is prepared apart.
   ...(!registering && opened?.jobId === activeSumUpPayment.jobId ? { ready_ms: Math.round(now - opened.at) } : {}),
   ...(!registering && timing ? { checkout_ms: Math.round(now - timing.startedAt) } : {}),
   ...(!registering && timing?.functionMs != null ? { function_ms: timing.functionMs } : {}),
  });
 }, [activeSumUpPayment, assistedPayOption, cardSetup]);

 const handleSumUpWidgetError = useCallback((error: unknown, widgetContext?: {
  option: AssistedApplicationPaymentOption;
  checkoutId: string;
  widgetResetKey: number;
  directPayment?: boolean;
 }) => {
  if (!activeSumUpPayment || !isCurrentAssistedCardWidget(widgetContext)) return;
  if (sumUpPaymentSubmissionLockRef.current) {
   clearSumUpPaymentResponseTimeout();
   updateSumUpPaymentRecoveryStatus('pending');
   setSumUpPaymentBusy(false);
  }
  else setSumUpPaymentBusy(false);
  setAssistedCheckoutError(t('jobBoard.assisted.checkoutError'));
  trackAssistedApplicationEvent('checkout_failed', {
   ...activeSumUpPayment.eventContext,
   payment_provider: 'sumup',
   reason: 'widget_load_failed',
   error_code: getAssistedApplicationCheckoutErrorCode(error),
  });
 }, [activeSumUpPayment, clearSumUpPaymentResponseTimeout, isCurrentAssistedCardWidget, t, updateSumUpPaymentRecoveryStatus]);

 // The registration form: created the first time it is needed, and prepared ahead when the pointer or the
 // focus reaches the second option. The look-ahead only downloads and prepares (one request per order, no
 // order created, nothing counted toward the open-orders limit): what it finds acts on the screen only once the
 // second option is the chosen one (`assistedPayOptionRef`). See assistedApplicationCardSetupLookahead.ts.
 const prepareCardSetup = useCallback(async (explicitRetry = false) => {
  const payment = activeSumUpPayment;
  if (!payment || payment.requestVersion !== assistedCheckoutRequestVersionRef.current
   || sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle'
   || (cardSetupFailed && !explicitRetry) || !payOnSubmissionFlag.enabled || payLaterBlock || !authUser?.getIdToken) return;
  await cardSetupLookaheadRef.current.prepare({
   orderId: payment.orderId,
   requestVersion: payment.requestVersion,
   hasForm: cardSetup?.orderId === payment.orderId,
   create: async (orderId) => {
    const result = await createAssistedApplicationCardSetup({ orderId, locale }, authUser);
    if (result.recoveryState === 'pending') {
     sumUpPaymentSubmissionLockRef.current = true;
     updateSumUpPaymentRecoveryStatus('pending');
     setSumUpPaymentBusy(false);
    }
    return result;
   },
   isStale: (version) => assistedCheckoutRequestVersionRef.current !== version,
   chosen: () => assistedPayOptionRef.current === 'on_submission',
   onStart: () => setCardSetupFailed(false),
   onForm: (orderId, checkoutId, amountCents) => setCardSetup({ orderId, checkoutId, amountCents }),
   // The card of this order is registered already: nothing left to pay here.
   onRegistered: (_orderId) => {
    if (!sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatusRef.current === 'idle') {
     completeSumUpOrder(payment);
    }
   },
   onFailure: (error) => {
    if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
    const code = getAssistedApplicationCardSetupErrorCode(error);
    trackAssistedApplicationEvent('checkout_failed', {
     ...payment.eventContext,
     payment_provider: 'sumup',
     payment_option: 'on_submission',
     reason: 'card_setup_failed',
     error_code: code,
    });
    const block = payOnSubmissionBlockFor(code);
    if (block) {
     setPayLaterBlock(block);
     assistedPayOptionRef.current = 'now';
     setAssistedPayOption('now');
    } else {
     setCardSetupFailed(true);
    }
   },
  });
 }, [activeSumUpPayment, authUser, cardSetup, cardSetupFailed, completeSumUpOrder, locale, payLaterBlock, payOnSubmissionFlag.enabled]);

 const selectAssistedPayOption = useCallback((option: AssistedApplicationPaymentOption) => {
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  if (option === assistedPayOptionRef.current) return;
  assistedPayOptionRef.current = option;
  setAssistedPayOption(option);
  setAssistedCheckoutError(null);
  if (option === 'on_submission') void prepareCardSetup();
 }, [prepareCardSetup]);

 // The order may be created after the second option was chosen (slow checkout): prepare the form then.
 useEffect(() => {
  if (assistedPayOption === 'on_submission' && activeSumUpPayment?.orderId) void prepareCardSetup();
  // Only a new choice or a new order starts a preparation; a failure waits for the retry button.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 }, [assistedPayOption, activeSumUpPayment?.orderId]);

 const retryCardSetup = useCallback(async () => {
  const payment = activeSumUpPayment;
  const expiredCheckoutId = cardSetupExpiredCheckoutId;
  if (expiredCheckoutId && payment?.orderId && authUser?.getIdToken) {
   if (sumUpPaymentRecoveryStatusRef.current === 'checking') return;
   const recoveryRequest = ++sumUpPaymentRecoveryRequestRef.current;
   const requestVersion = payment.requestVersion;
   const isCurrent = () => sumUpPaymentRecoveryRequestRef.current === recoveryRequest
    && assistedCheckoutRequestVersionRef.current === requestVersion;
   updateSumUpPaymentRecoveryStatus('checking');
   setSumUpPaymentBusy(true);
   try {
    const result = await createAssistedApplicationCardSetup({
     orderId: payment.orderId,
     locale,
     retryTerminalCheckout: true,
     expectedCheckoutId: expiredCheckoutId,
    }, authUser);
    if (!isCurrent()) return;
    if (result.orderId !== payment.orderId) {
     updateSumUpPaymentRecoveryStatus('pending');
     setSumUpPaymentBusy(false);
     return;
    }
    if (result.status === 'authorized') {
     clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'on_submission');
     setCardSetupExpiredCheckoutId(null);
     updateSumUpPaymentRecoveryStatus('idle');
     completeSumUpOrder(payment);
     return;
    }
    if (result.status === 'pending' && result.recoveryState === 'retryable'
     && result.checkoutId && result.checkoutId !== expiredCheckoutId) {
     clearLocalAssistedApplicationPaymentAttempt(payment.orderId, 'on_submission');
     setCardSetup({ orderId: payment.orderId, checkoutId: result.checkoutId, amountCents: result.amountCents });
     setCardSetupExpiredCheckoutId(null);
     setCardSetupFailed(false);
     setSumUpPaymentDismissed(false);
     sumUpPaymentSubmissionLockRef.current = false;
     updateSumUpPaymentRecoveryStatus('idle');
     setSumUpPaymentBusy(false);
     setAssistedCheckoutError(null);
     advanceSumUpPaymentWidgetResetKey();
     return;
    }
    if (result.status === 'terminal' && result.terminalStatus === 'FAILED') {
     setCardSetupExpiredCheckoutId(null);
     setCardSetup({ orderId: payment.orderId, checkoutId: expiredCheckoutId });
     setCardSetupFailed(false);
     setAssistedCheckoutError(t('jobBoard.assisted.paymentProcessing'));
    }
    updateSumUpPaymentRecoveryStatus('pending');
    setSumUpPaymentBusy(false);
   } catch {
    if (!isCurrent()) return;
    // The backend reuses the same reservation/reference after an uncertain create response.
    updateSumUpPaymentRecoveryStatus('pending');
    setSumUpPaymentBusy(false);
   }
   return;
  }
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  setCardSetupFailed(false);
  void prepareCardSetup(true);
 }, [activeSumUpPayment, advanceSumUpPaymentWidgetResetKey, authUser, cardSetupExpiredCheckoutId, clearLocalAssistedApplicationPaymentAttempt, completeSumUpOrder, locale, openOrderLaterAmountCents, prepareCardSetup, updateSumUpPaymentRecoveryStatus]);

 // The offer is counted once it is known which screen it is: the provider and the «paga dopo» switch decide it.
 const priceExperimentReady = assistedApplicationPriceVariantReady && assistedApplicationPaymentProviderReady && payOnSubmissionFlag.ready;
 const payOnSubmissionOffered = (unifiedAssistedCheckout || sumUpSheetCheckout)
  && payOnSubmissionFlag.enabled && payLaterBlock !== 'unavailable';
 useEffect(() => {
  if (payOnSubmissionOffered || sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle'
   || assistedPayOptionRef.current === 'now') return;
  assistedPayOptionRef.current = 'now';
  setAssistedPayOption('now');
  setCardSetup(null);
 }, [payOnSubmissionOffered]);
 useEffect(() => {
  const option = assistedResumeOptionRef.current;
  if (!option || !payOnSubmissionOffered) return;
  assistedResumeOptionRef.current = null;
  selectAssistedPayOption(option);
 }, [payOnSubmissionOffered, selectAssistedPayOption]);
 const unifiedPaymentOptions = payOnSubmissionOffered ? {
  enabled: true,
  selected: assistedPayOption,
  disabled: sumUpPaymentBusy || sumUpPaymentRecoveryStatus !== 'idle' || sumUpPaymentSubmissionLockRef.current,
  onSelect: selectAssistedPayOption,
  onPrepare: () => { void prepareCardSetup(); },
  laterBlocked: payLaterBlock === 'limit' ? 'limit' as const : null,
 } : undefined;
 const sheetPaymentOptionsContext = sumUpSheetCheckout && !boardSingleScreen && payOnSubmissionOffered
  ? activeSumUpPayment?.eventContext : undefined;
 const sheetOptionsShownJobsRef = useRef(new Set<string>());
 useEffect(() => {
  if (!sheetPaymentOptionsContext || sheetOptionsShownJobsRef.current.has(sheetPaymentOptionsContext.jobId)) return;
  sheetOptionsShownJobsRef.current.add(sheetPaymentOptionsContext.jobId);
  trackAssistedApplicationEvent('assisted_application_payment_options_shown', {
   ...sheetPaymentOptionsContext,
   trigger: 'offerwall_first',
   payment_option: 'now',
   // The context is the open order's, with its own amount.
   price_eur_cents: sheetPaymentOptionsContext.price_eur_cents,
  });
 }, [sheetPaymentOptionsContext]);

 const selectSheetPayOption = (option: AssistedApplicationPaymentOption) => {
  if (!sheetPaymentOptionsContext || option === assistedPayOption || sumUpPaymentSubmissionLockRef.current
   || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  trackAssistedApplicationEvent('assisted_application_payment_option_selected', {
   ...sheetPaymentOptionsContext,
   trigger: 'offerwall_first',
   payment_option: option,
   price_eur_cents: option === 'now' ? sheetPaymentOptionsContext.price_eur_cents : openOrderLaterAmountCents ?? ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  });
  selectAssistedPayOption(option);
 };

 // A treatment click can happen on a list card while auth is still resolving.
 // Keep the selected job queued and route it as soon as the detail host is
 // allowed to open; otherwise the list has no offer mount and the click looks
 // like a dead CTA.
 useEffect(() => {
  if (!assistedApplicationJob || isSpontaneousJob(assistedApplicationJob) || isJobDetailView || !authResolved) return;
  openDetail(assistedApplicationJob, true);
 }, [assistedApplicationJob, authResolved, isJobDetailView]);

 // Rewarded treatment clicks from a list card need the same detail host as
 // clicks from the detail CTA. Keeping the selected job on the original route
 // means the video never creates a second crawlable URL or a separate page.
 useEffect(() => {
  if (!rewardedApplicationJob || isJobDetailView || !authResolved) return;
  openDetail(rewardedApplicationJob, true);
 }, [rewardedApplicationJob, authResolved, isJobDetailView]);

 const [tapAwaitingAddress, setTapAwaitingAddress] = useState<{ jobId: string; surface: string; detail: Partial<JobListing> } | null>(null);
 // The command just clicked: a tap held for the address shows its activity there.
 const tappedCommandRef = useRef<HTMLElement | null>(null);
 useEffect(() => {
  if (!selectedJob?.addressInDetail) return;
  const remember = (event: Event) => {
   tappedCommandRef.current = (event.target as Element).closest<HTMLElement>('button, a');
  };
  document.addEventListener('click', remember, true);
  return () => document.removeEventListener('click', remember, true);
 }, [selectedJob?.addressInDetail]);
 // True only while handleApply answers a held tap (useHeldApplyTap below).
 const answeringHeldTapRef = useRef(false);
 // The employer opens in a new tab, never in this one (owner decision
 // 2026-09-29), and a new tab wants a recent click. Behind a held tap there
 // may be none left, and WebKit takes only the click itself: the visitor gets
 // the offer's "open" card, whose click opens it. A tab blocked all the same
 // brings that card too, so the tap always has an answer.
 const openEmployer = (job: JobListing, surface: string) => {
  const showOpenCard = () => {
   applicationOfferOpenRef.current = true;
   openCardSurfaceRef.current = surface;
   setRewardedApplicationOpenCardOnly(true);
   setRewardedApplicationResumed(true);
   setRewardedApplicationJob(job);
  };
  const heldTap = answeringHeldTapRef.current;
  if (heldTap && (navigator.userActivation?.isActive === false || usesWebKitPopupPolicy())) {
   showOpenCard();
   return;
  }
  const opened = heldTap ? watchNewTabOpened() : null;
  void redirectExternalApplication(job, surface, false);
  void opened?.then((ok) => {
   if (ok || applicationOfferOpenRef.current) return;
   // This exit is already counted: the card only opens the employer.
   rewardedExitCountedRef.current = true;
   showOpenCard();
  });
 };
 const handleApply = (job: JobListing, surface = 'job_board_apply') => {
  dropHeldApplyTap(); // this command answers it
  if (candidateProposalId && job.id === selectedJob?.id) {
   const panel = document.getElementById(CANDIDATE_PROPOSAL_ANCHOR);
   panel?.focus({ preventScroll: true });
   panel?.scrollIntoView({ block: 'start' });
   return;
  }
  const action = resolveJobActionDestination(job);
  if (action.kind !== 'application') {
   window.open(action.href, '_blank', 'noopener,noreferrer');
   return;
  }
  // A compact-catalogue row has no application address until job-detail
  // answers: hold the tap rather than open an empty or guessed one.
  if (job.addressInDetail && isExternalApplicationJob(job)) {
   const command = tappedCommandRef.current;
   if (command) showBusy(command, true);
   const found = fetchJobDetailResilient(job.id, job.slug).catch((): Partial<JobListing> => ({}));
   // Waited for as long as a held tap on the served link, then given up.
   const giveUp = new Promise<Partial<JobListing>>((resolve) => setTimeout(resolve, HELD_APPLY_MAX_MS, {}));
   void Promise.race([found, giveUp]).then((detail) => {
    if (command) showBusy(command, false);
    setTapAwaitingAddress({ jobId: job.id, surface, detail });
   });
   return;
  }
  if (conciergeAction.apply(job)) return;
  // An application offer for this click is already open (double click, or a
  // click that reached the page behind the dialog): one gesture, one offer.
  if (applicationOfferOpenRef.current) return;
  // A list CTA starts the same journey that its detail/offer host resumes.
  if (!isJobDetailView) Analytics.trackJobApplicationStep({ jobId: String(job.id), jobSlug: job.slugByLocale?.it || job.slug || '', employerKey: job.companyKey || undefined }, 'list_select');
  const isExternal = isExternalApplicationJob(job);
  const mode = (job as { applyMode?: string }).applyMode;
  // Keep anonymous job-board visitors on the sign-in/subscription funnel.
  // The detail view is the only surface allowed to request the rewarded ad
  // before sign-in, because it owns the canonical rewarded offer host.
  if (isExternal) {
   applicationIntentSyncRef.current = {
    jobId: String(job.id),
    promise: recordJobApplicationIntent(job, surface),
   };
  } else {
   // In-house/forward-email applications have no external hand-off to await;
   // the server-side intent is still recorded before the form is shown.
   applicationIntentSyncRef.current = null;
   void recordJobApplicationIntent(job, surface);
  }
  if (isExternal && assistedApplicationVariant === 'rewarded_ad' && !authUser?.uid && !isJobDetailView) {
   onRequireAuth?.();
   return;
  }
  const rewardedAccessExpiresAt = isExternal && assistedApplicationVariant === 'rewarded_ad'
   ? getRewardedApplicationAccessExpiresAt()
   : null;
   const eventId = trackPublisherApplySignals(job, surface);
  // In-house / forward-email publisher ads apply via the on-page
 // PublisherApplyForm (#candidatura), NOT an external URL. For these,
 // applyUrl/url point back at the ad's own /lavoro/<slug> page, so opening
 // job.url in a new tab just re-shows the listing ("returns to the ad"
 // bug). Scroll to the in-page form instead.
 if (mode === 'in_house' || mode === 'forward_email') {
  trackPublisherApplyClick(job as { publisherJobId?: string | null }, { eventId: eventId });
  document.getElementById('candidatura')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return;
 }
 // External publisher ads: count the apply click too (session-debounced, so it
 // never double-counts with the header logo/title links). No-op for crawled jobs.
 trackPublisherApplyClick(job as { publisherJobId?: string | null }, { eventId: eventId });
 if (isExternal && assistedApplicationVariant === 'rewarded_ad') {
  trackAssistedApplicationEvent(
   'job_apply_click',
   { ...assistedApplicationJobContext(job, assistedApplicationVariant), surface },
  );
  if (killSwitches.rewardedApplicationAd || rewardedAccessExpiresAt !== null) {
   if (rewardedAccessExpiresAt !== null) {
    trackAssistedApplicationEvent(
     'rewarded_application_access_used',
     { ...assistedApplicationJobContext(job, assistedApplicationVariant), surface, access_expires_at: rewardedAccessExpiresAt, access_ttl_hours: REWARDED_APPLICATION_ACCESS_TTL_HOURS },
    );
   }
   openEmployer(
    job,
    killSwitches.rewardedApplicationAd ? 'rewarded_application_killswitch' : 'rewarded_application_entitlement',
   );
   return;
  }
  // Keep the rewarded lifecycle inside the current job detail. This leaves the
  // canonical URL, JobPosting markup, and visible job copy untouched; only the
  // post-click application action is gated by the rewarded video.
  trackAssistedApplicationEvent(
   'rewarded_application_offer_requested',
   { ...assistedApplicationJobContext(job, assistedApplicationVariant), surface, provider: 'google_gpt_rewarded_web' },
  );
  applicationOfferOpenRef.current = true;
  setRewardedApplicationJob(job);
  if (!isJobDetailView) openDetail(job, true);
  return;
 }
 if (assistedApplicationVariant === 'assisted_application') {
  if (sumUpPaymentSubmissionLockRef.current || sumUpPaymentRecoveryStatusRef.current !== 'idle') return;
  trackAssistedApplicationEvent(
   'job_apply_click',
   { ...assistedApplicationJobContext(job, assistedApplicationVariant), surface },
  );
  // List/card surfaces do not render the offer host themselves. Route those
  // clicks through the detail render, where `assistedApplicationOfferJsx` is
  // mounted, so the treatment CTA never becomes an invisible state update.
  if (!invalidateAssistedCheckout()) return;
  setAssistedOfferSource('experiment');
  applicationOfferOpenRef.current = true;
  setAssistedApplicationJob(job);
  if (!isJobDetailView) openDetail(job, true);
  return;
 }
 openEmployer(job, surface);
 };

 // The held «Candidati» tap, answered once job-detail has brought the address.
 useEffect(() => {
  if (!tapAwaitingAddress) return;
  setTapAwaitingAddress(null);
  const { jobId, surface, detail } = tapAwaitingAddress;
  if (selectedJob?.id !== jobId) return; // the visitor moved on
  // No detail: the served job page carries the address in its seed.
  if (!detail.url && !detail.applyUrl) {
   Analytics.trackJobApplicationStep({ jobId, jobSlug: selectedJob.slugByLocale?.it || selectedJob.slug || '', employerKey: selectedJob.companyKey || undefined }, 'handoff_error', { transport_type: 'beacon' });
   window.location.reload();
   return;
  }
  answeringHeldTapRef.current = true;
  handleApply({ ...selectedJob, ...detail }, surface);
  answeringHeldTapRef.current = false;
 // eslint-disable-next-line react-hooks/exhaustive-deps
 }, [tapAwaitingAddress]);

 // Receipts of earlier rewarded grants (services/rewardedHandoffLedger.ts)
 // leave from a visible job-board page: the visitor who never came back to
 // the tab after the employer's page opened is counted on the next visit.
 useEffect(() => {
  flushHandoffReceipts();
 }, []);

 // Resume the click that reloaded the page for the Offerwall, once, when the
 // same job detail is back with its apply path decided. The click's apply
 // signals and intent were recorded before the reload; only the offer reopens.
 const offerwallResumeCheckedRef = useRef(false);
 useEffect(() => {
  if (offerwallResumeCheckedRef.current || !selectedJob || selectedJob.addressInDetail
  || !authResolved || !assistedApplicationVariantReady) return;
  offerwallResumeCheckedRef.current = true;
  const resume = takeOfferwallResume(String(selectedJob.id));
  if (!resume) return;
  if (
   assistedApplicationVariant !== 'rewarded_ad'
   || killSwitches.rewardedApplicationAd
   || !isExternalApplicationJob(selectedJob)
   || applicationOfferOpenRef.current
  ) return;
  // The reload's reason and the gate/consent state at the click travel in the
  // marker: the event the offer sent just before the reload does not arrive.
  const context = {
   ...assistedApplicationJobContext(selectedJob, assistedApplicationVariant),
   surface: 'rewarded_application_resume',
   ...resume,
  };
  const accessExpiresAt = getRewardedApplicationAccessExpiresAt();
  if (accessExpiresAt !== null) {
   trackAssistedApplicationEvent('rewarded_application_access_used', {
    ...context,
    access_expires_at: accessExpiresAt,
    access_ttl_hours: REWARDED_APPLICATION_ACCESS_TTL_HOURS,
   });
   // No click behind this hand-off: a new tab would be blocked, and this tab
   // would take the visitor off the site. The offer shows only its "open"
   // card, whose click opens the new tab.
   applicationOfferOpenRef.current = true;
   setRewardedApplicationOpenCardOnly(true);
   setRewardedApplicationResumed(true);
   setRewardedApplicationJob(selectedJob);
   return;
  }
  trackAssistedApplicationEvent('rewarded_application_offer_resumed', context);
  applicationOfferOpenRef.current = true;
  setRewardedApplicationFreeChosen(resume.choice === 'free');
  setRewardedApplicationResumed(true);
  setRewardedApplicationJob(selectedJob);
  // Checked once per page load, when the detail is ready.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 }, [selectedJob, authResolved, assistedApplicationVariantReady]);

 // The apply link of the served page was tapped while the session was being checked: answer that tap, once.
 useHeldApplyTap({
  offerSlug: initialJobSlug,
  decided: Boolean(selectedJob) && authResolved && !newsletterAutologinInFlight,
  hasAccess,
  applyReady: assistedApplicationVariantReady,
  apply: () => {
   if (!selectedJob) return;
   answeringHeldTapRef.current = true;
   handleApply(selectedJob);
   answeringHeldTapRef.current = false;
  },
 });

 // After «Accedi e paga» the board comes back with the account (remounted by App's key, or reloaded by the
 // mobile redirect): reopen the offer the candidate was on, once. Its own automatic start, or the effect
 // below, then opens the order.
 useEffect(() => {
  if (!assistedAccountUser || !authResolved || !assistedApplicationVariantReady) return;
  const marker = readAssistedCheckoutAuthResume();
  if (!marker?.source || applicationOfferOpenRef.current) return;
  const spontaneous = marker.source === 'spontaneous';
  const job = spontaneous
   ? marker.job as JobListing | undefined
   : selectedJob && String(selectedJob.id) === marker.jobId ? selectedJob : undefined;
  // Wait for the switches that decide what the offer looks like.
  if (!job || job.addressInDetail || boardSingleScreenEnabled === null || !assistedApplicationPaymentProviderReady) return;
  if (spontaneous) {
   if (!spontaneousOfferAvailable) return;
  } else if (!isExternalApplicationJob(job)) {
   return;
  } else if (marker.source === 'experiment') {
   if (assistedApplicationVariant !== 'assisted_application') return;
  } else if (assistedApplicationVariant !== 'rewarded_ad' || !offerwallPaidFallbackEnabled
   || (marker.source === 'rewarded'
    && (killSwitches.rewardedApplicationAd || getRewardedApplicationAccessExpiresAt() !== null))) {
   return;
  }
  clearAssistedCheckoutAuthResume();
  assistedResumeJobRef.current = String(job.id);
  assistedResumeOptionRef.current = marker.paymentOption ?? null;
  applicationOfferOpenRef.current = true;
  if (marker.source === 'rewarded') {
   assistedPaidChosenRef.current = true;
   setRewardedApplicationJob(job);
   return;
  }
  setAssistedOfferSource(marker.source);
  setAssistedApplicationJob(job);
 }, [
  assistedAccountUser?.uid,
  authResolved,
  assistedApplicationVariantReady,
  assistedApplicationVariant,
  assistedApplicationPaymentProviderReady,
  boardSingleScreenEnabled,
  offerwallPaidFallbackEnabled,
  spontaneousOfferAvailable,
  selectedJob?.id,
  selectedJob?.addressInDetail,
 ]);

 // The offers with a pay button have no automatic start: after the sign-in the order is opened here.
 useEffect(() => {
  const jobId = assistedResumeJobRef.current;
  if (!jobId || boardSingleScreen || unifiedAssistedCheckout) return;
  const job = [assistedApplicationJob, rewardedApplicationJob].find((open) => open && String(open.id) === jobId);
  if (!job) return;
  void startAssistedCheckout(job, job === rewardedApplicationJob ? { trigger: 'offerwall_first' } : {});
 }, [assistedApplicationJob, rewardedApplicationJob, boardSingleScreen, unifiedAssistedCheckout]);

 const handleShare = async (job: JobListing) => {
 const url = `${window.location.origin}${buildJobPath(job)}`;
 const title = sanitizeJobTitle(localizedJobDisplayTitle(job, locale));
 try {
 if (navigator.share) {
 await navigator.share({ title, text: `${title} — ${job.company}`, url });
 } else {
 await navigator.clipboard.writeText(url);
 }
 Analytics.trackSelectContent('job_board_share', `${job.company}_${title}`);
 } catch {
 // user cancelled share
 }
 };

 const navigateToRelatedSearch = useCallback((keyword: string) => {
 const searchSlug = buildSearchSlug(keyword, locale);
 applySearchQuery(keyword);
 // Keyword search hubs are Switzerland-wide (aggregate), mirroring the
 // related-search anchor hrefs (jobBoardCanton: JOB_BOARD_CANTON_AGGREGATE);
 // without it the SPA nav would collapse onto the legacy TI section.
 onJobRouteChange?.(searchSlug, JOB_BOARD_CANTON_AGGREGATE);
 }, [locale, onJobRouteChange]);

 // ── Salary estimate widgets (frontaliere vs CH resident) ───────────────
 // Net figures come from the SAME fiscal logic as the calculator — see
 // services/jobNetEstimate.ts (issue #4307). Never reimplement the
 // tax/contribution math here.
 const [salaryEstimates, setSalaryEstimates] = useState<JobNetEstimate | null>(null);
 useEffect(() => {
 if (!selectedJob) { setSalaryEstimates(null); return; }
 // EUR-denominated postings aren't a CHF net estimate — hide the widget
 // rather than mislabel a currency mismatch.
 if (selectedJob.currency === 'EUR') { setSalaryEstimates(null); return; }
 const minRaw = Number(selectedJob.salaryMin) || Number(selectedJob.baseSalary?.value?.minValue);
 const maxRaw = Number(selectedJob.salaryMax) || Number(selectedJob.baseSalary?.value?.maxValue);
 // Without a salary there is nothing to estimate: do not fetch the tax tables.
 if (!(minRaw > 0)) { setSalaryEstimates(null); return; }
 let cancelled = false;
 import('@/services/jobNetEstimate').then(({ estimateJobNetSalary }) => {
 if (cancelled) return;
 const estimate = estimateJobNetSalary(minRaw, maxRaw);
 setSalaryEstimates(estimate);
 }).catch(() => setSalaryEstimates(null));
 return () => { cancelled = true; };
 }, [selectedJob]);

 const fmtNet = (v: number) => `CHF ${v.toLocaleString('de-CH')}`;

 // Deep-link into the calculator prefilled with this job's salary + canton
 // (issue #4307 scope item 2 — ?reddito=&cantone=, read back by the
 // reverse-bridge on the calculator side).
 const salaryCalcHref = salaryEstimates
 ? buildPath({ activeTab: 'calculator' }, locale) + `?reddito=${salaryEstimates.salaryMax || salaryEstimates.salaryMin}&cantone=${encodeURIComponent(selectedJob?.canton || '')}`
 : '';
 const goToCalc = (e: React.MouseEvent, variant: 'frontaliere' | 'resident' | 'cta') => {
 e.preventDefault();
 // SPA navigation: push route + apply query string, avoid full page reload / 404 flash
 const reddito = salaryEstimates?.salaryMax || salaryEstimates?.salaryMin;
 if (selectedJob) Analytics.trackJobNetWidgetClick(selectedJob.id, variant);
 nav.navigateTo('calculator');
 if (reddito) {
 const url = buildPath({ activeTab: 'calculator' }, locale) + `?reddito=${reddito}&cantone=${encodeURIComponent(selectedJob?.canton || '')}`;
 history.replaceState(history.state, '', url);
 }
 };

 const salaryEstimateWidget = salaryEstimates && selectedJob ? (
 <JobNetWidgetImpression jobId={selectedJob.id} jobKey={buildListingDedupKey(selectedJob)}>
 <Callout status="warning" icon={<Calculator size={15} />} className="rounded-xl">
 <div className="text-sm font-bold text-heading mb-3">
 {t('jobBoard.salaryEstimate.cta')}
 </div>
 <div className="space-y-3">
 {/* Frontaliere (Permit G) */}
 <a
 href={salaryCalcHref}
 onClick={(e) => goToCalc(e, 'frontaliere')}
 className="block rounded-lg bg-warning-subtle border border-warning-border/50 p-3 hover:bg-warning-subtle transition-colors cursor-pointer"
 >
 <div className="text-xs font-semibold text-warning mb-1">
 {t('jobBoard.salaryEstimate.frontaliere')}
 </div>
 <div className="text-lg font-bold text-warning">
 {salaryEstimates.frontaliere.max
 ? t('jobBoard.salaryEstimate.monthly', { min: fmtNet(salaryEstimates.frontaliere.min), max: fmtNet(salaryEstimates.frontaliere.max) })
 : t('jobBoard.salaryEstimate.monthlySingle', { value: fmtNet(salaryEstimates.frontaliere.min) })}
 </div>
 </a>
 {/* CH Resident (Permit B) */}
 <a
 href={salaryCalcHref}
 onClick={(e) => goToCalc(e, 'resident')}
 className="block rounded-lg bg-success-subtle border border-success-border/50 p-3 hover:bg-success-subtle transition-colors cursor-pointer"
 >
 <div className="text-xs font-semibold text-success mb-1">
 {t('jobBoard.salaryEstimate.resident')}
 </div>
 <div className="text-lg font-bold text-success">
 {salaryEstimates.resident.max
 ? t('jobBoard.salaryEstimate.monthly', { min: fmtNet(salaryEstimates.resident.min), max: fmtNet(salaryEstimates.resident.max) })
 : t('jobBoard.salaryEstimate.monthlySingle', { value: fmtNet(salaryEstimates.resident.min) })}
 </div>
 </a>
 </div>
 <p className="mt-2 text-xs text-muted">{t('jobBoard.salaryEstimate.note')}</p>
 <a
 href={salaryCalcHref}
 onClick={(e) => goToCalc(e, 'cta')}
 className="mt-3 w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 min-h-[44px] text-sm font-semibold bg-warning-strong hover:bg-warning-strong-hover text-on-accent rounded-lg transition-colors"
 >
 <Calculator size={14} />
 {t('jobBoard.salaryEstimate.cta')}
 </a>
 </Callout>
 </JobNetWidgetImpression>
 ) : null;

 // ── Sector salary context (USTAT metadata) ──────────────────────────────
 const sectorContext = useMemo(() => {
 if (!selectedJob) return null;
 return getJobSalaryContext(selectedJob.category || '');
 }, [selectedJob]);

 const sectorContextWidget = sectorContext ? (
 <div className="rounded-xl border border-edge bg-surface-alt/50 p-3 text-xs">
 <div className="flex items-center gap-1.5 font-semibold text-body mb-2">
 <Briefcase size={13} className="text-link" />
 {t('jobBoard.sectorContext.title')}
 </div>
 <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-subtle">
 <span>{t('jobBoard.sectorContext.employees', { count: sectorContext.employeeCount.toLocaleString('de-CH'), ...cantonI18n })}</span>
 {sectorContext.frontialieriDiscount > 0 && (
 <span>{t('jobBoard.sectorContext.frontialieriGap', { pct: String(sectorContext.frontialieriDiscount) })}</span>
 )}
 {sectorContext.cclMinimumAnnual > 41600 && (
 <span>{t('jobBoard.sectorContext.cclMinimum', { amount: `CHF ${(sectorContext.cclMinimumAnnual / 1000).toFixed(1)}k` })}</span>
 )}
 {sectorContext.educationPremiumRatio > 1.3 && (
 <span>{t('jobBoard.sectorContext.educationPremium', { pct: String(Math.round((sectorContext.educationPremiumRatio - 1) * 100)) })}</span>
 )}
 </div>
 <p className="mt-1.5 text-xs text-muted">{t('jobBoard.sectorContext.source')}</p>
 </div>
 ) : null;

 // Post-apply receipt (issue #5040). The authenticated detail CTA is rendered
 // once below this receipt, through the same component and writer as the
 // pre-apply publisher path. Anonymous visitors keep the dedicated
 // `job_detail_anonymous` CTA, whose form/auth handoff remains diagnostically
 // separate from the measured `job_detail_button` surface.
 const appliedNoticeJsx = appliedAlertSurfaceVisible ? (
 <div
 role="status"
 className="rounded-xl border border-success-border bg-success-subtle p-3 space-y-2"
 >
 <div className="flex items-start gap-2">
 <CheckCircle2 className="w-4 h-4 text-success shrink-0 mt-0.5" aria-hidden="true" />
 <div className="min-w-0">
 <p className="text-sm font-semibold font-display text-heading">
 {t('jobBoard.applied.title')}
 </p>
 <p className="mt-0.5 text-xs text-subtle">{t('jobBoard.applied.body')}</p>
 </div>
 </div>
 <div className="flex flex-wrap gap-2">
 <button
 type="button"
 onPointerEnter={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onPointerDown={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onFocus={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onClick={() => handleApply(selectedJob)}
 className="inline-flex items-center gap-2 px-3 py-2 min-h-[44px] text-xs font-medium text-muted hover:text-strong transition-colors"
 >
 {t('jobBoard.applied.reopen')}
 </button>
 </div>
 </div>
 ) : null;

 // Job-detail alert prompt (fixed-position toast). Extracted to a variable so
 // it can be rendered in ALL JobBoard return branches — the component uses an
 // early-return chain, and the detail-view returns previously did not include
 // it, so the prompt effect fired on the detail view but had no render slot and
 // the toast never appeared. Rendered in the list + both detail returns below.
 const jobDetailPromptJsx = (jobDetailPromptVisible && !similarTopShown && jobDetailPromptCategory && userEmail && userId) ? (
 <Suspense fallback={null}>
 <JobDetailAlertPrompt
 category={jobDetailPromptCategory}
 userId={userId}
 email={userEmail}
 locale={locale}
 sourceJobSlug={selectedJob?.slug ?? null}
 sourceJobUrl={selectedJob?.url ?? null}
 sourceJobTitle={selectedJob?.title ?? null}
 cantonCode={selectedJob?.canton ?? null}
 onShown={() => { markJobAlertPromptShown('job-detail-alert-prompt'); Analytics.trackJobAlertCtaShown('job_detail_prompt', jobDetailPromptCategory); }}
 onClose={() => {
 setJobDetailPromptVisible(false);
 setJobDetailPromptCategory(null);
 }}
 onAccepted={() => {
 const category = jobDetailPromptCategory;
 Analytics.trackJobAlertCtaClick('job_detail_prompt', 'accept', category);
 }}
 onSubscribed={() => {
 const category = jobDetailPromptCategory;
 Analytics.trackJobAlertCtaClick('job_detail_prompt', 'success', category);
 // Mirror inline-form behaviour: fire job_alert_created on successful
 // one-tap subscribe so Firestore writes and PostHog counts reconcile.
 Analytics.trackJobAlertCreated({
 keywords: category || '',
 location: selectedJob?.canton ?? '',
 frequency: 'weekly',
 surface: 'job_detail_prompt',
 });
 // Review PR #4338, bug G: keep the shared getUserAlerts cache correct —
 // this surface just created a new alert every other surface's cached
 // eligibility read needs to see.
 invalidateUserAlertsCache();
 import('@/services/jobDetailAlertGating').then(({ loadGatingState, saveGatingState, recordAccept, normalizeKeyword }) => {
 const next = recordAccept(loadGatingState(), new Date(), normalizeKeyword(category));
 saveGatingState(next);
 }).catch(() => {});
 }}
 onDismissed={() => {
 dismissJobAlertPrompt();
 const category = jobDetailPromptCategory;
 Analytics.trackJobAlertCtaClick('job_detail_prompt', 'dismiss', category);
 import('@/services/jobDetailAlertGating').then(({ loadGatingState, saveGatingState, recordDismiss, normalizeKeyword }) => {
 const next = recordDismiss(loadGatingState(), new Date(), normalizeKeyword(category));
 saveGatingState(next);
 }).catch(() => {});
 }}
 onErrored={() => {
 Analytics.trackJobAlertCtaClick('job_detail_prompt', 'error', jobDetailPromptCategory);
 }}
 onManage={() => {
 // The manager (JobAlertForm) only mounts on the job-board LIST view, not
 // on this detail page — so leaving the detail first is required, then the
 // freshly-mounted form picks up the queued request (consumeJobAlertOpen)
 // even though it mounts lazily. Dispatching the DOM event here alone hit no
 // listener and went nowhere.
 requestJobAlertOpen();
 setJobDetailPromptVisible(false);
 setJobDetailPromptCategory(null);
 backToList();
 }}
 />
 </Suspense>
 ) : null;

 const jobViewersActivityPromptJsx = (
  isJobDetailView
  && selectedJob
  && authResolved
  && (!authUser?.uid || authUser.isAnonymous === true)
  && !authGateOpen
  && !saveAuthPromptOpen
  && !isCrawlerVisitor
  && !isLikelyBotVisitor
 ) ? (
  <Suspense fallback={null}>
   <JobViewersActivityPrompt
    key={String(selectedJob.id)}
    jobId={String(selectedJob.id)}
    enabled={jobGate.ready && jobGate.arm !== 'popup_off'}
   />
  </Suspense>
 ) : null;

 // Anonymous job-detail visitors have the strongest intent signal before the
 // apply click, but the authenticated prompt above cannot serve them. Keep a
 // visible, category-based alert CTA in the detail header and hand anonymous
 // clicks back to the list, where JobAlertForm owns email capture and auth.
 const detailAlertCategoryLabel = selectedJob
  ? (t(categoryTranslationKey(selectedJob)) || '').trim()
  : '';
 const detailAlertCtaJsx = enableJobAlerts && isJobDetailView && selectedJob && detailAlertCategoryLabel && (!userId || !userEmail) ? (
  <Suspense fallback={null}>
   <JobBoardFilterAlertCta
    userId={null}
    email={null}
    locale={locale}
    context="category"
    label={similarTopShown ? t('jobBoard.similarTop.cta') : undefined}
    keywordLabel={detailAlertCategoryLabel}
    cantonCode={selectedJob.canton ?? null}
    formOrigin="job_detail_anonymous"
    onAnonymousAuthRequired={onRequireAuth}
    onImpression={() => Analytics.trackJobAlertCtaShown('job_detail_anonymous', detailAlertCategoryLabel)}
    onAnonymousOpen={() => {
     Analytics.trackJobAlertCtaClick('job_detail_anonymous', 'open', detailAlertCategoryLabel);
     backToList();
    }}
   />
 </Suspense>
 ) : null;

 // One authenticated detail CTA owns both placements: before apply for a
 // publisher ad, and after apply for an ordinary listing (or the same pinned
 // publisher ad). Keeping one component mounted avoids a second impression
 // when the receipt appears, while its service branch preserves the job pin,
 // keyword, canton and source provenance at write time.
 // In the V11 half it offers similar jobs, so not the pin on this ad.
 const detailAlertJobId = isPublisherAd && selectedJob && !similarTopShown
  ? String(selectedJob.id || (selectedJob as { publisherJobId?: string | null }).publisherJobId || '')
  : null;
 const detailAlertButtonJsx = detailAlertButtonVisible && selectedJob ? (
  <Suspense key="job-detail-alert-button" fallback={null}>
   <JobDetailJobAlertButton
    jobId={detailAlertJobId}
    keyword={detailAlertKeyword}
    cantonCode={selectedJob.canton ?? null}
    userId={userId}
    email={userEmail}
    locale={locale}
    sourceJobSlug={selectedJob.slug ?? null}
    sourceJobUrl={selectedJob.url ?? null}
    sourceJobTitle={selectedJob.title ?? null}
    label={similarTopShown ? t('jobBoard.similarTop.cta') : appliedAlertSurfaceVisible ? t('jobBoard.applied.alertCta') : undefined}
    successLabel={similarTopShown ? t('jobBoard.similarTop.success') : undefined}
    onImpression={() => Analytics.trackJobAlertCtaShown('job_detail_button', detailAlertKeyword || selectedJob.title)}
    onAccepted={() => Analytics.trackJobAlertCtaClick('job_detail_button', 'accept', detailAlertKeyword || selectedJob.title)}
    onSubscribed={() => {
     Analytics.trackJobAlertCtaClick('job_detail_button', 'success', detailAlertKeyword || selectedJob.title);
     Analytics.trackJobAlertCreated({
      keywords: detailAlertJobId ? selectedJob.title || '' : detailAlertKeyword,
      location: selectedJob.canton || '',
      frequency: detailAlertJobId ? 'daily' : 'weekly',
      surface: 'job_detail_button',
     });
     invalidateUserAlertsCache();
    }}
    onErrored={() => {
     Analytics.trackJobAlertCtaClick('job_detail_button', 'error', detailAlertKeyword || selectedJob.title);
    }}
   />
  </Suspense>
 ) : null;

 // V11: the served offers after the description and, under them, the one email
 // invite of the page: the two CTAs above move here, the toasts stay off.
 const similarTopJsx = similarTopShown && selectedJob ? (
  <StaticSimilarOffers
   inviteText={t('jobBoard.similarTop.invite')}
   onOpen={(href, position) => Analytics.trackJobSimilarTopClick(selectedJob.slug || '', href, position)}
  >
   {detailAlertCtaJsx ?? detailAlertButtonJsx}
  </StaticSimilarOffers>
 ) : null;

 // Saved-jobs alert nudge toast (#4467).
 //
 // The `&& !jobDetailPromptVisible` that used to be here was the ONLY overlap
 // guard in the tree: one hardcoded pair out of the ten a family of five
 // bottom-anchored prompts produces, and it deleted the nudge rather than
 // deferring it. Both prompts now claim a popupQueue slot through
 // BottomPromptShell, which covers every pair — including the two rendered
 // from other subtrees, which no boolean here could have reached — and
 // PROMOTES the loser once the winner is dismissed instead of dropping it.
 const savedJobsNudgeJsx = savedNudge && !similarTopShown ? (
 <Suspense fallback={null}>
 <SavedJobsAlertNudge
 categoryLabel={savedNudge.categoryLabel}
 cantonCode={savedNudge.cantonCode}
 cantonLabel={savedNudge.cantonCode ? getCantonLabel(savedNudge.cantonCode, locale) : null}
 onShown={() => {
 // The saved-jobs nudge has its own `nudge_*` funnel and stays outside the
 // campaign's seven-surface denominator, but its generic shown event keeps the
 // raw `job_alert_created` pair attributable for GA4 diagnostics.
 Analytics.trackJobAlertCtaShown('saved_jobs_nudge', savedNudge.categoryLabel);
 Analytics.trackEvent('nudge_shown', {
 nudge: 'saved_jobs_alert',
 saved_count: savedNudge.savedCount,
 nudge_category: savedNudge.category,
 nudge_canton: savedNudge.cantonCode || '(none)',
 })
 }}
 userId={userId}
 email={userEmail}
 locale={locale}
 onClose={handleSavedNudgeClose}
 onAcceptTapped={handleSavedNudgeAcceptTapped}
 onAccepted={handleSavedNudgeAccepted}
 onAnonymousAccept={() => {
 // Hand off to the JobAlertForm (owns auth + email capture),
 // prefilling the derived keyword. Accept is terminal for the nudge;
 // the form flow has its own job_alert_created tracking. On the LIST
 // view the form is already mounted → the `openJobAlert` DOM event
 // expands + scrolls it. From DETAIL the form isn't mounted → same
 // queued-request + backToList dance as the prompt's onManage above.
 saveNudgeState(recordNudgeAccepted(loadNudgeState(), new Date()));
 if (isJobDetailView) {
 requestJobAlertOpen(savedNudge.categoryLabel, 'saved_jobs_nudge');
 backToList();
 } else {
 openJobAlertForm(savedNudge.categoryLabel, 'saved_jobs_nudge');
 }
 }}
 onDismissed={handleSavedNudgeDismissed}
 />
 </Suspense>
 ) : null;

 // On screen only while an offer's code is still arriving (it is loaded
 // ahead, see above): a "Candidati" click never looks dead.
 const applicationOfferCodeLoadingJsx = (
  <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/55 px-4 backdrop-blur-sm" data-testid="application-offer-code-loading">
   <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-stripe border border-edge bg-surface px-5 py-4 shadow-stripe-lg">
    <Loader2 className="h-5 w-5 shrink-0 animate-spin text-accent motion-reduce:animate-none" aria-hidden="true" />
    <p className="text-sm font-semibold text-heading">{t('jobBoard.rewardedOffer.loading')}</p>
   </div>
  </div>
 );

 const sheetCheckoutNeedsRefresh = Boolean(sheetPaymentOptionsContext
  && activeSumUpPayment?.requestVersion !== assistedCheckoutRequestVersionRef.current);
 const cardCheckoutFailed = Boolean((sheetPaymentOptionsContext || boardFallbackSingleScreen || (boardSingleScreen && rewardedApplicationJob))
  && assistedPayOption === 'now' && assistedCheckoutError && sumUpPaymentRecoveryStatus === 'idle');
 // The registration checkout can be prepared ahead, but only the selected option's SumUp form is mounted.
 const payCheckoutId = !activeSumUpPayment || cardCheckoutFailed || sheetCheckoutNeedsRefresh
  || sumUpPaymentExpiredCheckoutId === activeSumUpPayment?.checkoutId
  ? null : activeSumUpPayment.checkoutId;
 const panelPaymentOption = payOnSubmissionOffered || sumUpPaymentSubmissionLockRef.current
  ? assistedPayOption : 'now';
 const registerCheckoutId = !activeSumUpPayment || sheetCheckoutNeedsRefresh
  ? null : cardSetup?.orderId === activeSumUpPayment.orderId ? cardSetup.checkoutId : null;
 const assistedApplicationCardPanelJsx = (
  <Suspense fallback={<div className="min-h-[496px] rounded-stripe border border-edge bg-surface-alt" aria-busy="true" />}>
   <AssistedApplicationCardPanel
    option={panelPaymentOption}
    checkoutId={panelPaymentOption === 'on_submission' ? registerCheckoutId : payCheckoutId}
    locale={locale}
    onResponse={handleSumUpResponse}
    onError={handleSumUpWidgetError}
    onReady={handleSumUpReady}
    onCheckPayment={checkSumUpPaymentStatus}
    paymentCheckStatus={sumUpPaymentRecoveryStatus}
    widgetResetKey={sumUpPaymentWidgetResetKey}
    onSubmitStart={async (widgetContext) => {
     const payment = activeSumUpPayment;
     if (!payment || !widgetContext || !isCurrentAssistedCardWidget(widgetContext) || sumUpPaymentSubmissionLockRef.current
      || sumUpPaymentRecoveryStatusRef.current !== 'idle') return false;
     setExitQuestionRequested(false);
     sumUpPaymentSubmissionLockRef.current = true;
     updateSumUpPaymentRecoveryStatus('checking');

     setAssistedCheckoutError(null);
     setSumUpPaymentBusy(true);
     reportAssistedPaymentChoice('button');
     try {
      await markAssistedApplicationPaymentAttempt(
       payment.orderId, widgetContext.checkoutId, panelPaymentOption, locale, payment.user,
      );
       updateSumUpPaymentRecoveryStatus('pending');
      return true;
     } catch {
      sumUpPaymentSubmissionLockRef.current = true;
      updateSumUpPaymentRecoveryStatus('pending');
      setSumUpPaymentBusy(false);
      setAssistedCheckoutError(t('jobBoard.assisted.paymentProcessing'));
      return false;
     }
    }}
    onClose={closeSumUpPayment}
    onRetry={panelPaymentOption === 'on_submission'
     ? retryCardSetup
     : sumUpPaymentExpiredCheckoutId ? retryExpiredPaymentCheckout : retryUnifiedCheckout}
    error={assistedCheckoutError}
    busy={sumUpPaymentBusy || assistedCheckoutBusy || sumUpPaymentSubmissionLockRef.current}
    prepareFailed={(panelPaymentOption === 'on_submission' && (cardSetupFailed || Boolean(cardSetupExpiredCheckoutId)))
     || (panelPaymentOption === 'now' && Boolean(sumUpPaymentExpiredCheckoutId))
     || cardCheckoutFailed}
    amountCents={activeSumUpPayment?.amountCents}
    laterAmountCents={openOrderLaterAmountCents}
   />
  </Suspense>
 );

 const checkoutContinueJob = assistedApplicationJob || rewardedApplicationJob;
 const checkoutContinueEventContext = checkoutContinueJob ? {
  ...assistedApplicationJobContext(checkoutContinueJob, assistedApplicationVariant),
  ...assistedApplicationPriceEventContext,
  ...(isSpontaneousJob(checkoutContinueJob) ? { source: 'spontaneous' } : {}),
  payment_option: assistedPayOption,
  price_eur_cents: assistedPayOption === 'now'
   ? openOrderAmountCents ?? ASSISTED_APPLICATION_PRICE_EUR_CENTS
   : openOrderLaterAmountCents ?? ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
 } : null;
 const assistedCheckoutContinueJsx = activeCheckoutRedirect ? (
  <div role="status" aria-live="polite" className="w-full">
   <a
    href={activeCheckoutRedirect.url}
    onClick={() => {
     assistedPaidChosenRef.current = true;
     checkoutNavigationStartedRef.current = true;
     if (checkoutContinueEventContext) {
      trackAssistedApplicationEvent('assisted_application_choose_paid', checkoutContinueEventContext);
     }
    }}
    className="inline-flex min-h-12 w-full items-center justify-center rounded-stripe bg-accent px-4 py-3 text-center text-sm font-semibold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
    data-testid="assisted-application-checkout-continue"
   >
    {t('jobBoard.assisted.checkoutContinue')}
   </a>
  </div>
 ) : null;

 // Without an account the button takes the place of the payment form (not while the session is restoring).
 const assistedSignInJsx = !assistedAccountUser && !authLoading && !activeSumUpPayment && !activeCheckoutRedirect
  && !assistedCheckoutBusy && checkoutContinueJob ? (
  <AssistedApplicationSignInButton
   option={assistedPayOption}
   price={sheetPaymentPrices.currentPrice}
   busy={assistedSignInBusy}
   onClick={() => {
    void signInForAssistedCheckout(checkoutContinueJob, {
     trigger: boardSingleScreen ? OFFERWALL_FIRST_UNIFIED_TRIGGER : 'unified_checkout_open',
    });
   }}
  />
 ) : null;

 const boardCheckoutPaymentProps = {
  orderAmountCents: openOrderAmountCents,
  orderLaterAmountCents: openOrderLaterAmountCents,
  paymentOptions: unifiedPaymentOptions ? {
   ...unifiedPaymentOptions,
   disabled: sumUpPaymentBusy || sumUpPaymentRecoveryStatus !== 'idle' || sumUpPaymentSubmissionLockRef.current
    || (!activeSumUpPayment && Boolean(assistedCheckoutError)),
  } : undefined,
  paymentWidget: sumUpPaymentDismissed ? null : assistedSignInJsx ? assistedSignInJsx
   : activeCheckoutRedirect ? assistedCheckoutContinueJsx
   : !activeSumUpPayment && assistedCheckoutError ? null
   : <div className="min-h-[496px] min-w-0">{assistedApplicationCardPanelJsx}</div>,
 };

 const assistedApplicationOfferJsx = activeSumUpPayment && !sumUpPaymentDismissed && !unifiedAssistedCheckout && !boardFallbackSingleScreen && !(boardSingleScreen && rewardedApplicationJob) ? (
  <Suspense fallback={applicationOfferCodeLoadingJsx}>
   <SumUpPaymentSheet onClose={closeSumUpPayment} busy={sumUpPaymentBusy || sumUpPaymentSubmissionLockRef.current}>
    {payOnSubmissionOffered ? (
     <AssistedApplicationPaymentChoice
      selected={assistedPayOption}
      onSelect={selectSheetPayOption}
      onPrepare={prepareCardSetup}
      laterBlocked={payLaterBlock === 'limit' ? 'limit' : null}
      disabled={sumUpPaymentBusy || sheetCheckoutNeedsRefresh}
      prices={sheetPaymentPrices}
     />
    ) : null}
    <div className="min-h-[496px] min-w-0">{assistedApplicationCardPanelJsx}</div>
   </SumUpPaymentSheet>
  </Suspense>
 ) : assistedApplicationJob && assistedOfferAvailable ? (
  <Suspense fallback={applicationOfferCodeLoadingJsx}>
   <AssistedApplicationOffer
    jobId={String(assistedApplicationJob.id)}
    companyId={String(assistedApplicationJob.companyKey || assistedApplicationJob.company || 'unknown')}
    companyName={assistedApplicationJob.company}
    jobTitle={sanitizeJobTitle(localizedJobDisplayTitle(assistedApplicationJob, locale))}
    variant={assistedApplicationVariant}
    copyVariant={assistedApplicationCopyVariant}
    layoutVariant={boardFallbackSingleScreen ? 'variant_7' : assistedApplicationLayoutVariant}
    layoutExperimentActive={!boardFallbackSingleScreen && assistedApplicationLayoutExperimentActive}
    priceVariant={assistedApplicationPriceVariant}
    priceExperimentActive={priceExperimentShown}
    priceExperimentReady={priceExperimentReady}
    orderAmountCents={openOrderAmountCents}
    orderLaterAmountCents={openOrderLaterAmountCents}
    unifiedCheckout={unifiedAssistedCheckout || boardFallbackSingleScreen}
    trigger={spontaneousOfferOpen ? 'spontaneous' : boardFallbackSingleScreen ? OFFERWALL_FIRST_UNIFIED_TRIGGER : undefined}
    paymentOptions={boardFallbackSingleScreen ? boardCheckoutPaymentProps.paymentOptions : unifiedAssistedCheckout ? unifiedPaymentOptions : undefined}
    paymentWidget={boardFallbackSingleScreen ? boardCheckoutPaymentProps.paymentWidget : unifiedAssistedCheckout && assistedSignInJsx ? assistedSignInJsx : payOnSubmissionOffered && unifiedAssistedCheckout && (activeSumUpPayment || (!assistedCheckoutError && !activeCheckoutRedirect)) ? (
     assistedApplicationCardPanelJsx
    ) : unifiedAssistedCheckout && activeSumUpPayment ? (
     assistedApplicationCardPanelJsx
    ) : unifiedAssistedCheckout ? assistedCheckoutContinueJsx : null}
    jobDetails={assistedApplicationJobDetails(assistedApplicationJob)}
    onChooseExternal={handleAssistedExternal}
    onChoosePaid={boardFallbackSingleScreen ? retryUnifiedCheckout : handleAssistedPaid}
    onClose={() => {
     const eligible = !hasUnresolvedPayment() && !rewardedApplicationFreeChosen;
     if (!invalidateAssistedCheckout()) return;
     setAssistedApplicationJob(null);
     setAssistedOfferSource('experiment');
     if (eligible) setExitQuestionRequested(true);
    }}
    paidLoading={sumUpPaymentBusy || (!boardFallbackSingleScreen && assistedCheckoutBusy)
     || (sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatus !== 'idle')}
    error={assistedCheckoutError}
    dismissed={sumUpPaymentDismissed}
   />
 </Suspense>
 ) : null;

 const sumUpPaymentRecoveryBannerJsx = sumUpPaymentDismissed && sumUpPayment
  && sumUpPaymentSubmissionLockRef.current ? (
  <div role="status" aria-live="polite" className="mb-4 rounded-stripe border border-warning-border bg-warning-subtle/60 p-4" data-testid="sumup-payment-recovery-banner">
   <p className="text-sm text-body">{t('jobBoard.assisted.paymentProcessing')}</p>
   <button
    type="button"
    onClick={() => { void checkSumUpPaymentStatus(); }}
    disabled={sumUpPaymentRecoveryStatus === 'checking'}
    aria-busy={sumUpPaymentRecoveryStatus === 'checking'}
    className="mt-3 inline-flex min-h-[44px] items-center justify-center rounded-stripe bg-accent px-4 py-2 text-sm font-semibold text-on-accent disabled:cursor-wait disabled:opacity-60"
   >
    {t('jobBoard.assisted.card.checkPaymentStatus')}
   </button>
  </div>
 ) : null;

 // The list view has no offer host of its own: a spontaneous application opens the same offer here.
 const spontaneousOfferJsx = assistedApplicationJob && isSpontaneousJob(assistedApplicationJob) ? assistedApplicationOfferJsx : null;

 const rewardedApplicationOfferJsx = (!activeSumUpPayment || boardSingleScreen) && rewardedApplicationJob
  && (assistedApplicationVariant === 'rewarded_ad' || rewardedApplicationOpenCardOnly) ? (
  <Suspense fallback={applicationOfferCodeLoadingJsx}>
   <RewardedApplicationOffer
    jobId={String(rewardedApplicationJob.id)}
    companyId={String(rewardedApplicationJob.companyKey || rewardedApplicationJob.company || 'unknown')}
    companyName={rewardedApplicationJob.company}
    jobTitle={sanitizeJobTitle(localizedJobDisplayTitle(rewardedApplicationJob, locale))}
    copyVariant={assistedApplicationCopyVariant}
    layoutVariant={assistedApplicationLayoutVariant}
    layoutExperimentActive={assistedApplicationLayoutExperimentActive}
    priceVariant={assistedApplicationPriceVariant}
    priceExperimentActive={priceExperimentShown}
    priceExperimentReady={priceExperimentReady}
    jobDetails={assistedApplicationJobDetails(rewardedApplicationJob)}
    onContinue={handleRewardedApplicationContinue}
    onUnavailable={handleRewardedApplicationUnavailable}
    onDismiss={(unpaidChoice) => {
     const eligible = unpaidChoice && !hasUnresolvedPayment() && !rewardedApplicationFreeChosen;
     if (!invalidateAssistedCheckout()) return;
     setRewardedApplicationJob(null);
     if (eligible) setExitQuestionRequested(true);
    }}
    dismissed={sumUpPaymentDismissed}
    resumed={rewardedApplicationResumed}
    startInHandoff={rewardedApplicationOpenCardOnly}
    onReload={handleRewardedApplicationReload}
    // The paid offer first, the Offerwall prepared hidden behind it (owner
    // decision 2026-10-03), under the same Remote Config flag as the paid
    // fallback: ASSISTED_APPLICATION_OFFERWALL_FALLBACK off restores the
    // Offerwall-only click.
    paidChoice={offerwallPaidFallbackEnabled && !rewardedApplicationFreeChosen ? {
     onChoosePaid: () => startAssistedCheckout(rewardedApplicationJob, { trigger: 'offerwall_first' }),
     paidLoading: assistedCheckoutBusy || sumUpPaymentBusy
      || (sumUpPaymentSubmissionLockRef.current && sumUpPaymentRecoveryStatus !== 'idle'),
     error: assistedCheckoutError,
     ...(boardSingleScreen ? {
      onChoosePaid: () => startBoardCheckout(rewardedApplicationJob),
      onChoiceVisible: () => autoStartBoardCheckout(rewardedApplicationJob),
      onChooseFree: () => invalidateAssistedCheckout(),
      unifiedCheckout: true,
      paidLoading: sumUpPaymentBusy || sumUpPaymentSubmissionLockRef.current
       || sumUpPaymentRecoveryStatus !== 'idle',
      ...boardCheckoutPaymentProps,
     } : {}),
    } : undefined}
    paidOfferSeen={rewardedApplicationFreeChosen}
    paidChosen={() => assistedPaidChosenRef.current}
   />
  </Suspense>
 ) : null;

 const authGateModalJsx = authGateOpen ? (
 <div className="fixed inset-0 z-[90] flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) dismissAuthGate('modal'); }}>
 <div aria-hidden="true" className="absolute inset-0 bg-black/45 backdrop-blur-sm" />
 <div role="dialog" aria-modal="true" aria-label={t('jobBoard.gate.title') || 'Accedi per continuare'} className="relative w-full max-w-md rounded-stripe border border-edge bg-surface p-5 space-y-4">
 {/* Close X button */}
 <div className="flex items-start justify-between">
 <div className="flex items-center gap-3">
 <img src="/icons/icon-192x192.png" alt="Frontaliere Ticino" width={40} height={40} className="flex-shrink-0 rounded-stripe" loading="lazy" />
 <div>
 <h2 className="text-lg font-bold font-display text-heading">{t('jobBoard.gate.title')}</h2>
 <p className="text-xs font-medium text-accent">frontaliereticino.ch</p>
 <p className="text-sm text-subtle">{t('jobBoard.gate.subtitle')}</p>
 </div>
 </div>
 <button type="button" onClick={() => dismissAuthGate('modal')} className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-stripe text-muted hover:text-subtle" aria-label={t('common.close')}>
 <X size={18} />
 </button>
 </div>

 {/* Pending job info */}
 {pendingJob && (
 <div className="flex items-center gap-3 p-3 rounded-stripe bg-surface-alt border border-edge">
 <Briefcase size={16} className="text-accent flex-shrink-0" />
 <div className="min-w-0">
 <p className="text-sm font-semibold text-heading line-clamp-2">{sanitizeJobTitle(localizedJobDisplayTitle(pendingJob, locale))}</p>
 <p className="text-sm text-muted line-clamp-2">{pendingJob.company}{pendingJob.location ? ` — ${pendingJob.location}` : ''}</p>
 </div>
 </div>
 )}

 {/* Trust signals — above CTAs */}
 <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-subtle">
 <span className="inline-flex items-center gap-1"><CheckCircle2 size={12} className="text-success" />{t('jobBoard.gate.benefit1')}</span>
 <span className="inline-flex items-center gap-1"><CheckCircle2 size={12} className="text-success" />{t('jobBoard.gate.benefit2')}</span>
 <span className="inline-flex items-center gap-1"><CheckCircle2 size={12} className="text-success" />{t('jobBoard.gate.benefit3')}</span>
 <span className="inline-flex items-center gap-1"><Shield size={12} className="text-success" />{t('jobBoard.gate.privacyNote')}</span>
 </div>

 <EmailConsentCheckbox
  consentKey="communicationsOptIn"
  locale={locale}
  className="text-xs text-muted leading-relaxed"
 />

 {/* Social proof */}
 {jobs.length > 0 && (
 <p className="text-xs font-medium text-accent">
 {jobs.length.toLocaleString()}+ {locale === 'it' ? 'annunci disponibili' : locale === 'de' ? 'verfügbare Stellenangebote' : locale === 'fr' ? 'offres disponibles' : 'listings available'}
 </p>
 )}

 <div className="space-y-3">
 {/* One fixed 44px slot for the Google control (CLS). GIS re-renders its
     iframe at ~80px before settling at 44px, and the fallback used to be
     stacked UNDER the GIS container and removed on readiness: both moved
     everything below the gate by 36-52px. The fallback now overlays the
     GIS container inside the same box, so readiness swaps pixels only. */}
 <div className="relative h-[44px]" data-google-signin-slot>
 <div ref={modalGoogleButtonRef} className="absolute inset-0 flex w-full items-center justify-center overflow-hidden rounded-stripe" />
 {!modalGoogleButtonReady && (
 <div className="absolute inset-0">
 <button
 type="button"
 onClick={() => {
  const job = pendingJob || selectedJob;
  const ctx = job ? buildJobTrackingContext(job) : { jobSlug: null };
  Analytics.trackJobAuthGate('method_click', {
   surface: 'modal',
   method: 'google',
   authState: 'anonymous',
   variant: gateVariant,
   experimentId: gateExperimentId,
   jobSlug: ctx.jobSlug,
  });
  Analytics.trackJobAuthFunnel('auth_method_click', {
   method: 'google',
   ...ctx,
   surface: 'modal',
   authState: 'anonymous',
   variant: gateVariant,
   experimentId: gateExperimentId,
   jobSlug: ctx.jobSlug,
  });
  void handleAuthAndOpen('google', 'modal');
 }}
 disabled={authBusy !== null}
 className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-stripe bg-surface border border-edge hover:bg-surface-raised disabled:opacity-60 text-strong text-sm font-semibold shadow-sm transition-colors"
 >
 {authBusy === 'google' ? <Loader2 className="w-4 h-4 animate-spin" /> : (
 <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
 <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
 <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
 <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
 <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
 </svg>
 )}
 {t('newsletter.popup.googleSignIn')}
 </button>
 </div>
 )}
 </div>

 {/* LinkedIn Sign-In Button (conditional on Remote Config) */}
 {linkedInAvailable !== false && (
 <button
 type="button"
 disabled={authBusy !== null}
 onClick={() => {
 const job = pendingJob || selectedJob;
 if (job) {
 const ctx = buildJobTrackingContext(job);
 Analytics.trackJobAuthGate('method_click', {
  surface: 'modal',
  method: 'linkedin',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: ctx.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_method_click', {
  method: 'linkedin',
  ...ctx,
  surface: 'modal',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: ctx.jobSlug,
 });
 setAuthBusy('linkedin');
 saveAuthJobContext({
  slug: job.slug,
  company: job.company,
  title: sanitizeJobTitle(jobDisplayTitle(job)),
  location: job.location,
  category: job.category,
  searchQuery: searchQuery.trim() || null,
  surface: 'modal',
  variant: gateVariant,
  experimentId: gateExperimentId,
 });
 const jobSlug = deriveLocalizedJobSlug(job, locale);
 const section = getJobBoardSectionSlug(locale);
 const prefix = locale === 'it' ? '' : `/${locale}`;
 signInWithLinkedIn(`${prefix}/${section}/${jobSlug}/`.replace(/\/+/g, '/'))
 .catch(() => setAuthBusy(null));
 } else {
 setAuthBusy('linkedin');
 signInWithLinkedIn().catch(() => setAuthBusy(null));
 }
 }}
 className={`w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-stripe bg-brand-linkedin hover:bg-brand-linkedin-hover disabled:opacity-60 text-on-accent text-sm font-semibold transition-colors${linkedInPendingClass(linkedInAvailable)}`}
 >
 {authBusy === 'linkedin' ? <Loader2 className="w-4 h-4 animate-spin" /> : (
 <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
 )}
 {locale === 'it' ? 'Continua con LinkedIn' : locale === 'de' ? 'Mit LinkedIn fortfahren' : locale === 'fr' ? 'Continuer avec LinkedIn' : 'Continue with LinkedIn'}
 </button>
 )}

 {/* Divider */}
 <div className="flex items-center gap-3">
 <div className="flex-1 h-px bg-surface-raised" />
 <span className="text-sm text-muted">{t('jobBoard.authGateOrEmail')}</span>
 <div className="flex-1 h-px bg-surface-raised" />
 </div>

 {/* Email form */}
 <form
 onSubmit={(e) => { e.preventDefault(); void handleEmailAccess(); }}
 className="space-y-2"
 >
 <LinkedInReturnEmailHint visible={linkedinReturnFailed} />
 <EmailInput
 value={emailInput}
 onChange={setEmailInput}
 placeholder={t('jobBoard.authGateEmailPlaceholder')}
 className="w-full px-3 py-2.5 rounded-stripe border border-edge bg-surface text-sm text-heading placeholder-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 />
 <button
 type="submit"
 disabled={authBusy !== null || !emailInput.trim()}
 className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-stripe bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent text-sm font-semibold transition-colors"
 >
 {authBusy === 'email' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
 {t('jobBoard.authGateEmailCta')}
 </button>
 </form>
 </div>

 {authError && <p className="text-sm text-danger">{authError}</p>}
 </div>
 </div>
 ) : null;

 // Hero (badge + H1 + subtitle) for listing/search/location routes. Defined
 // BEFORE the jobsLoading gate so it can render DURING loading too — otherwise
 // this H1/subtitle (the LCP element) only paints after the ~1.9MB job index
 // downloads + the 5564-job parse/normalize finishes (#2350: lab LCP 4.5s,
 // render-delay 97%). Painting it on first mount (~2s) makes it the LCP; the
 // later loaded re-render is the same element/size so LCP isn't pushed back,
 // and the matching position keeps the hero shift-free (CLS).
 const hubAnswerHtml = staticHubAnswer();
 const listingHero = (
 <div className="text-center space-y-3">
 <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-accent-subtle text-accent rounded-full text-xs font-medium">
 <Briefcase className="w-4 h-4" />
 {t('jobBoard.badge')}
 </div>
 <h1 className="text-2xl sm:text-3xl font-bold font-display text-heading">
 {companyDisplayName
 ? t('jobBoard.companyPageTitle', { company: companyDisplayName, ...cantonI18n })
 : locationDisplayName
 ? t('jobBoard.locationPageTitle', { location: locationDisplayName, ...cantonI18n })
 : activeSearchHeadingQuery
 ? t('jobBoard.searchPageTitle', { query: activeSearchHeadingQuery })
 : t('jobBoard.title', cantonI18n)}
 </h1>
 <p className="text-sm sm:text-base text-subtle max-w-2xl mx-auto">{t('jobBoard.subtitle', cantonI18n)}</p>
 {hubAnswerHtml && (
 <p data-hub-answer className="text-sm leading-6 text-body max-w-2xl mx-auto [&_a]:text-accent [&_a]:underline" dangerouslySetInnerHTML={{ __html: hubAnswerHtml }} />
 )}
 {activeSearchHeadingQuery && !resultsResolving && (
 <p data-testid="job-board-search-result-summary" className="text-sm font-semibold text-accent" aria-live="polite">
 {t('jobBoard.resultsCount', { count: String(filteredJobs.length) })}
 </p>
 )}
 </div>
 );

 if (assistedApplicationReviewToken) {
  return (
   <Suspense fallback={<div className="mx-auto max-w-2xl px-4 py-12 text-center text-sm text-subtle">{t('jobBoard.assisted.loading')}</div>}>
    <AssistedApplicationReview token={assistedApplicationReviewToken} />
   </Suspense>
  );
 }

 if (assistedApplicationOrderId) {
  if (newsletterAutologinInFlight) {
   return <div className="mx-auto max-w-2xl px-4 py-12 text-center text-sm text-subtle" role="status">{t('jobBoard.assisted.loading')}</div>;
  }
  return (
   <Suspense fallback={<div className="mx-auto max-w-2xl px-4 py-12 text-center text-sm text-subtle">{t('jobBoard.assisted.loading')}</div>}>
    <AssistedApplicationUpload
     key={`${assistedApplicationOrderId}:${authUser?.uid ?? 'anonymous'}:${typeof window !== 'undefined' ? window.location.pathname : '/'}`}
     orderId={assistedApplicationOrderId}
     authUser={authUser}
     onRequireAuth={onRequireAuth}
    />
   </Suspense>
  );
 }

 if (jobsLoading) {
 // Expired job pages with seeded data: render the expired view immediately
 // instead of a spinner. Google's WRS executes JS and would otherwise see
 // a blank loading state, making all 4k+ soft-landing pages useless for SEO.
 if (expiredJob && initialJobSlug && !companySlugFilter && !locationSlugFilter && !searchSlugFilter) {
 return (
 <JobExpiredView
 job={expiredJob}
 relatedJobs={[]}
 onBack={backToList}
 hasAccess={hasAccess}
 authLoading={authLoading}
 />
 );
 }
 // A build-seeded active job-detail (window.__JOB_SEED__) renders its real
 // content immediately — skip the loader and fall through to the
 // `if (selectedJob)` block below so the page paints on the first frame
 // without waiting for the full index. (CLS-safe: real layout, no late jump.)
 // Without this, the loader masks the seed until jobsLoading flips false.
 const seededActiveDetail = selectedJob && initialJobSlug
 && !companySlugFilter && !locationSlugFilter && !searchSlugFilter;
 if (!seededActiveDetail) {
 // Non-seeded job-detail URL (SPA navigation, or a page built before the
 // seed shipped): render the layout-matching SkeletonJobDetail instead of the
 // generic centered spinner, so first paint matches the eventual detail layout
 // (CLS) and we never expose a generic loading state before the index resolves.
 // Seeded expired/orphan pages are exempt — `seeded` window-data renders
 // synchronously above. (#1511)
 if (initialJobSlug && !companySlugFilter && !locationSlugFilter && !searchSlugFilter && !seeded) {
 return <SkeletonJobDetail />;
 }
 // Listing/search/location pages must keep the final rail shell mounted while
 // the async job index resolves. The previous early return rendered only the
 // hero and a short placeholder, then inserted the banner/rails and full
 // filter footprint when the index arrived — a deterministic CLS on the
 // field-sensitive job-board landing. `resultsResolving` keeps the content
 // area in its loading state while this shell remains structurally stable.
 if (companySlugFilter) {
 return (
 // Company-brand pages keep a layout-matching skeleton because their loaded
 // hero is the richer EmployerBrandHub, not the listing hero.
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <SkeletonJobBoard />
 </JobBoardRailShell>
 );
 }
 }
 // Close the outer jobsLoading guard after the nested loading branches.
 }

 // Same skeleton the company page shows while jobs load: the plain listing
 // hero must not paint first and then be swapped for the curated one.
 if (employerBrandPending) {
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <SkeletonJobBoard />
 </JobBoardRailShell>
 );
 }

 const retryCatalog = () => {
 // Nothing on screen to keep: wait again, rather than answer «no results».
 if (jobs.length === 0) setJobsLoading(true);
 setCatalogAttempt((attempt) => attempt + 1);
 };
 // Said on every listing view, editorial landings included.
 const catalogFailedNoticeJsx = catalogLoadFailed ? (
 <div role="alert" data-testid="job-board-catalog-failed" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-body">
 <p>{t('jobBoard.catalog.failed')}</p>
 <button type="button" onClick={retryCatalog} className="min-h-11 rounded-xl px-3 font-semibold text-link underline">
 {t('jobBoard.catalog.retry')}
 </button>
 </div>
 ) : null;

 const authPendingNoticeJsx = authNotice?.kind === 'pending' ? (
 // Mobile-collapsed by design: the user is at the top of a job-detail page
 // and the auth-pending banner pushed the actual content below the fold on
 // small viewports (~3 short lines = ~140px of vertical real estate). The
 // <details> pattern keeps title + email visible (the essential signal —
 // "we sent you a link to this address") and tucks the description +
 // spam hint behind a 1-tap toggle on mobile. On `sm:` and up the banner
 // opens by default and stays open (open:hidden on the marker hides the
 // chevron once expanded). Native <details> needs no extra JS and remains
 // accessible to screen readers and keyboard users.
 <details
 className="group rounded-2xl border border-warning-border bg-warning-subtle px-4 py-3 text-left shadow-sm [&[open]]:py-4"
 open={typeof window !== 'undefined' ? window.matchMedia('(min-width: 640px)').matches : false}
 >
 <summary className="flex cursor-pointer list-none items-start gap-3 [&::-webkit-details-marker]:hidden">
 <div className="mt-0.5 rounded-full bg-warning-subtle p-2 text-warning">
 <Mail className="h-4 w-4" />
 </div>
 <div className="min-w-0 flex-1">
 <p className="text-sm font-bold text-warning">
 {t('newsletter.doubleOptIn.title')}
 </p>
 <p className="mt-1 truncate text-xs font-medium text-warning">{authNotice.email}</p>
 </div>
 <ChevronDown
 className="mt-1 h-4 w-4 shrink-0 text-warning transition-transform group-open:rotate-180 sm:hidden"
 aria-hidden="true"
 />
 </summary>
 <div className="mt-2 space-y-1 pl-9">
 <p className="text-sm text-warning">{t('newsletter.doubleOptIn.description')}</p>
 <p className="text-sm text-warning">{t('newsletter.doubleOptIn.spamHint')}</p>
 </div>
 </details>
 ) : null;

 if (editorialJobTodayLanding) {
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 <section className="rounded-3xl border border-info-border bg-gradient-to-br from-info-subtle via-surface to-success-subtle p-6 sm:p-8">
 <p className="text-xs font-bold uppercase tracking-[0.18em] text-info">
 {editorialJobTodayLanding.updatedLabel} · {new Date().toLocaleDateString('it-CH')}
 </p>
 <h1 className="mt-3 text-3xl sm:text-4xl font-extrabold font-display tracking-tight text-heading">
 {editorialJobTodayLanding.heading}
 </h1>
 <p className="mt-4 max-w-4xl text-sm sm:text-base leading-7 text-body">
 {editorialJobTodayLanding.description}
 </p>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">
 {editorialJobTodayLanding.intro}
 </p>
 </section>

 <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-sm text-subtle">
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialJobTodayLanding.totalJobs}</span> {editorialJobTodayLanding.countsLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialJobTodayLanding.sections.last24Hours.jobs.length}</span> {editorialJobTodayLanding.sections.last24Hours.label}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialJobTodayLanding.sections.last3Days.jobs.length}</span> {editorialJobTodayLanding.sections.last3Days.label}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialJobTodayLanding.sections.partTime.jobs.length}</span> {editorialJobTodayLanding.sections.partTime.label}</span>
 </div>

 <section className="rounded-2xl border border-edge bg-surface p-4 sm:p-5">
 <div className="flex flex-wrap gap-2">
 {editorialJobTodayLanding.internalLinks.map((link) => (
 <a
 key={link.href}
 href={link.href}
 className="inline-flex items-center rounded-full bg-accent-subtle px-3 py-1.5 text-xs font-bold text-accent no-underline hover:underline"
 >
 {link.label}
 </a>
 ))}
 </div>
 </section>

 <section className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between gap-4 mb-4">
 <h2 className="text-lg font-bold font-display text-heading">{editorialJobTodayLanding.sections.cityHubLabel}</h2>
 <a
 href={jobBoardListPath}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="text-sm font-bold text-accent no-underline hover:underline"
 >
 {editorialJobTodayLanding.openAllLabel}
 </a>
 </div>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
 {editorialJobTodayLanding.sections.cities.map((city) => {
 const { canton: cityCanton, slug: citySlug } = hubLinkRoute(city.href);
 return (
 <a
 key={city.href}
 href={buildPath({ activeTab: 'job-board', ...(cityCanton ? { jobBoardCanton: cityCanton } : {}), jobSlug: citySlug }, locale)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(citySlug, cityCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-4 py-3 no-underline hover:border-accent transition-colors"
 >
 <span className="font-semibold text-strong">{city.name}</span>
 <span className="text-sm font-bold text-accent">{city.count}</span>
 </a>
 );
 })}
 </div>
 </section>

 {catalogFailedNoticeJsx}
 {editorialLandingSections.map((section) => (
 <section key={section.id} id={section.id} className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">{section.label}</h2>
 <div className="space-y-3">
 {renderJobListWithAds(section.jobs, section.id)}
 </div>
 </section>
 ))}
 <JobListEndAd className="mt-4" />
 {authGateModalJsx}
 </div>
 </JobBoardRailShell>
 );
 }

 if (editorialOfficialGazetteLanding) {
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 <section className="rounded-3xl border border-info-border bg-gradient-to-br from-info-subtle via-surface to-success-subtle p-6 sm:p-8">
 <p className="text-xs font-bold uppercase tracking-[0.18em] text-info">
 {editorialOfficialGazetteLanding.updatedLabel} · {new Date().toLocaleDateString('it-CH')}
 </p>
 <h1 className="mt-3 text-3xl sm:text-4xl font-extrabold font-display tracking-tight text-heading">
 {editorialOfficialGazetteLanding.heading}
 </h1>
 <p className="mt-4 max-w-4xl text-sm sm:text-base leading-7 text-body">
 {editorialOfficialGazetteLanding.description}
 </p>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">
 {editorialOfficialGazetteLanding.intro}
 </p>
 </section>

 <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-sm text-subtle">
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialOfficialGazetteLanding.totalJobs}</span> {editorialOfficialGazetteLanding.countsLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialOfficialGazetteLanding.latestCount}</span> {editorialOfficialGazetteLanding.latestLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5">{editorialOfficialGazetteLanding.officialSourceLabel} <a href={editorialOfficialGazetteLanding.officialSourceUrl} target="_blank" rel="nofollow noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-accent no-underline hover:underline">concorsi.ti.ch <ArrowUpRight className="w-3.5 h-3.5" /></a></span>
 </div>

 <section className="rounded-2xl border border-edge bg-surface p-4 sm:p-5">
 <div className="flex flex-wrap gap-2">
 {editorialOfficialGazetteLanding.internalLinks.map((link) => {
 const localPath = link.href.startsWith(PUBLIC_SITE_URL) ? link.href.replace(PUBLIC_SITE_URL, '') : '';
 const localParts = localPath.split('/').filter(Boolean);
 const isBoardRoot = localParts.length <= (locale === 'it' ? 1 : 2);
 const slug = !isBoardRoot && localParts.length > 0 ? localParts[localParts.length - 1] : '';
 const linkCanton = hubLinkRoute(link.href).canton;
 if (!localPath) {
 return (
 <a
 key={link.href}
 href={link.href}
 className="inline-flex items-center rounded-full bg-accent-subtle px-3 py-1.5 text-xs font-bold text-accent no-underline hover:underline"
 >
 {link.label}
 </a>
 );
 }
 return (
 <a
 key={link.href}
 href={slug
  ? buildPath({ activeTab: 'job-board', ...(linkCanton ? { jobBoardCanton: linkCanton } : {}), jobSlug: slug }, locale)
  : (linkCanton ? buildPath({ activeTab: 'job-board', jobBoardCanton: linkCanton }, locale) : jobBoardListPath)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(slug || '', linkCanton || jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="inline-flex items-center rounded-full bg-accent-subtle px-3 py-1.5 text-xs font-bold text-accent no-underline hover:underline"
 >
 {link.label}
 </a>
 );
 })}
 </div>
 </section>

 <section className="grid gap-3 lg:grid-cols-3">
 {editorialOfficialGazetteLanding.explainerCards.map((card) => (
 <article key={card.title} className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading">{card.title}</h2>
 <p className="mt-3 text-sm leading-7 text-subtle">{card.body}</p>
 </article>
 ))}
 </section>

 {catalogFailedNoticeJsx}
 {editorialLandingSections.map((section) => (
 <section key={section.id} id={section.id} className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between gap-4 mb-4">
 <h2 className="text-lg font-bold font-display text-heading">{section.label}</h2>
 <a
 href={jobBoardListPath}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="text-sm font-bold text-accent no-underline hover:underline"
 >
 {editorialOfficialGazetteLanding.openAllLabel}
 </a>
 </div>
 <div className="space-y-3">
 {renderJobListWithAds(section.jobs, section.id)}
 </div>
 </section>
 ))}

 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {locale === 'it' ? 'Domande frequenti' : locale === 'en' ? 'Frequently asked questions' : locale === 'de' ? 'Häufige Fragen' : 'Questions fréquentes'}
 </h2>
 <div className="space-y-3">
 {editorialOfficialGazetteLanding.faq.map((entry) => (
 <details key={entry.question} className="rounded-2xl border border-edge px-4 py-3">
 <summary className="cursor-pointer text-sm font-bold text-heading">{entry.question}</summary>
 <p className="mt-3 text-sm leading-7 text-subtle">{entry.answer}</p>
 </details>
 ))}
 </div>
 </section>
 <JobListEndAd className="mt-4" />
 {authGateModalJsx}
 </div>
 </JobBoardRailShell>
 );
 }

 if (editorialNursesHubLanding) {
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 <section className="rounded-3xl border border-info-border bg-gradient-to-br from-info-subtle via-surface to-success-subtle p-6 sm:p-8">
 <p className="text-xs font-bold uppercase tracking-[0.18em] text-info">
 {editorialNursesHubLanding.updatedLabel} · {new Date().toLocaleDateString('it-CH')}
 </p>
 <h1 className="mt-3 text-3xl sm:text-4xl font-extrabold font-display tracking-tight text-heading">
 {editorialNursesHubLanding.heading}
 </h1>
 <p className="mt-4 max-w-4xl text-sm sm:text-base leading-7 text-body">
 {editorialNursesHubLanding.description}
 </p>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">
 {editorialNursesHubLanding.intro}
 </p>
 </section>

 <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-sm text-subtle">
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialNursesHubLanding.totalJobs}</span> {editorialNursesHubLanding.countsLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialNursesHubLanding.latestCount}</span> {editorialNursesHubLanding.latestLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialNursesHubLanding.variants.length}</span> {editorialNursesHubLanding.variantTitle}</span>
 </div>

 {editorialNursesHubLanding.variants.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">{editorialNursesHubLanding.variantTitle}</h2>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
 {editorialNursesHubLanding.variants.map((link) => {
 const { canton: targetCanton, slug: targetSlug } = hubLinkRoute(link.href);
 return (
 <a
 key={link.href}
 href={buildPath({ activeTab: 'job-board', ...(targetCanton ? { jobBoardCanton: targetCanton } : {}), jobSlug: targetSlug }, locale)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(targetSlug, targetCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-4 py-3 no-underline hover:border-accent transition-colors"
 >
 <span className="font-semibold text-strong">{link.label}</span>
 <span className="text-sm font-bold text-accent">{link.count}</span>
 </a>
 );
 })}
 </div>
 </section>
 )}

 <section className="grid gap-3 lg:grid-cols-3">
 {editorialNursesHubLanding.explainerCards.map((card) => (
 <article key={card.title} className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading">{card.title}</h2>
 <p className="mt-3 text-sm leading-7 text-subtle">{card.body}</p>
 </article>
 ))}
 </section>

 {catalogFailedNoticeJsx}
 {editorialLandingSections.map((section) => (
 <section key={section.id} id={section.id} className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between gap-4 mb-4">
 <h2 className="text-lg font-bold font-display text-heading">{section.label}</h2>
 <a
 href={jobBoardListPath}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="text-sm font-bold text-accent no-underline hover:underline"
 >
 {editorialNursesHubLanding.openAllLabel}
 </a>
 </div>
 <div className="space-y-3">
 {renderJobListWithAds(section.jobs, section.id)}
 </div>
 </section>
 ))}

 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {locale === 'it' ? 'Domande frequenti' : locale === 'en' ? 'Frequently asked questions' : locale === 'de' ? 'Häufige Fragen' : 'Questions fréquentes'}
 </h2>
 <div className="space-y-3">
 {editorialNursesHubLanding.faq.map((entry) => (
 <details key={entry.question} className="rounded-2xl border border-edge px-4 py-3">
 <summary className="cursor-pointer text-sm font-bold text-heading">{entry.question}</summary>
 <p className="mt-3 text-sm leading-7 text-subtle">{entry.answer}</p>
 </details>
 ))}
 </div>
 </section>
 <JobListEndAd className="mt-4" />
 {authGateModalJsx}
 </div>
 </JobBoardRailShell>
 );
 }

 if (editorialCareVariantLanding) {
 const { canton: parentCanton, slug: parentSlug } = hubLinkRoute(editorialCareVariantLanding.parentHubHref);
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 <section className="rounded-3xl border border-info-border bg-gradient-to-br from-info-subtle via-surface to-success-subtle p-6 sm:p-8">
 <p className="text-xs font-bold uppercase tracking-[0.18em] text-info">
 {editorialCareVariantLanding.updatedLabel} · {new Date().toLocaleDateString('it-CH')}
 </p>
 <h1 className="mt-3 text-3xl sm:text-4xl font-extrabold font-display tracking-tight text-heading">
 {editorialCareVariantLanding.heading}
 </h1>
 <p className="mt-4 max-w-4xl text-sm sm:text-base leading-7 text-body">
 {editorialCareVariantLanding.description}
 </p>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">
 {editorialCareVariantLanding.intro}
 </p>
 <button
 type="button"
 onClick={() => {
 onJobRouteChange?.(parentSlug, parentCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="mt-4 inline-flex items-center gap-2 rounded-full border border-accent-border px-4 py-2 min-h-[44px] text-sm font-bold text-accent"
 >
 <ArrowLeft className="w-4 h-4" />
 {/* BLOCK-B: Regionalize for national expansion — currently hardcodes Ticino/Tessin text */}
 {locale === 'it' ? 'Torna a infermieri in Ticino' : locale === 'en' ? 'Back to nurses in Ticino' : locale === 'de' ? 'Zurück zu Pflege-Jobs im Tessin' : 'Retour a infirmiers au Tessin'}
 </button>
 </section>

 <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-sm text-subtle">
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialCareVariantLanding.totalJobs}</span> {editorialCareVariantLanding.countsLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialCareVariantLanding.latestCount}</span> {editorialCareVariantLanding.latestLabel}</span>
 </div>

 {editorialCareVariantLanding.siblingLinks.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {locale === 'it' ? 'Altre offerte nella sanità' : locale === 'en' ? 'Other health jobs' : locale === 'de' ? 'Weitere Stellen im Gesundheitswesen' : 'Autres offres dans la santé'}
 </h2>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
 {editorialCareVariantLanding.siblingLinks.map((link) => {
 const { canton: targetCanton, slug: targetSlug } = hubLinkRoute(link.href);
 return (
 <a
 key={link.href}
 href={buildPath({ activeTab: 'job-board', ...(targetCanton ? { jobBoardCanton: targetCanton } : {}), jobSlug: targetSlug }, locale)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(targetSlug, targetCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-4 py-3 no-underline hover:border-accent transition-colors"
 >
 <span className="font-semibold text-strong">{link.label}</span>
 <span className="text-sm font-bold text-accent">{link.count}</span>
 </a>
 );
 })}
 </div>
 </section>
 )}

 {catalogFailedNoticeJsx}
 {editorialLandingSections.map((section) => (
 <section key={section.id} id={section.id} className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between gap-4 mb-4">
 <h2 className="text-lg font-bold font-display text-heading">{section.label}</h2>
 <a
 href={jobBoardListPath}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="text-sm font-bold text-accent no-underline hover:underline"
 >
 {editorialCareVariantLanding.openAllLabel}
 </a>
 </div>
 <div className="space-y-3">
 {renderJobListWithAds(section.jobs, section.id)}
 </div>
 </section>
 ))}
 <JobListEndAd className="mt-4" />
 {authGateModalJsx}
 </div>
 </JobBoardRailShell>
 );
 }

 if (editorialLocationLanding) {
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 <section className="rounded-3xl border border-info-border bg-gradient-to-br from-info-subtle via-surface to-success-subtle p-6 sm:p-8">
 <p className="text-xs font-bold uppercase tracking-[0.18em] text-info">
 {editorialLocationLanding.updatedLabel} · {new Date().toLocaleDateString('it-CH')}
 </p>
 <h1 className="mt-3 text-3xl sm:text-4xl font-extrabold font-display tracking-tight text-heading">
 {editorialLocationLanding.heading}
 </h1>
 <p className="mt-4 max-w-4xl text-sm sm:text-base leading-7 text-body">
 {editorialLocationLanding.description}
 </p>
 {hubAnswerHtml
 ? <p data-hub-answer className="mt-3 max-w-4xl text-sm leading-7 text-subtle [&_a]:text-accent [&_a]:underline" dangerouslySetInnerHTML={{ __html: hubAnswerHtml }} />
 : <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">{editorialLocationLanding.intro}</p>}
 </section>

 <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-sm text-subtle">
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialLocationLanding.totalJobs}</span> {editorialLocationLanding.countsLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialLocationLanding.latestCount}</span> {editorialLocationLanding.latestLabel}</span>
 </div>

 {editorialLocationLanding.relatedTypeLinks.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {locale === 'it' ? `Tipi di lavoro a ${editorialLocationLanding.location}` : locale === 'en' ? `Job types in ${editorialLocationLanding.location}` : locale === 'de' ? `Jobtypen in ${editorialLocationLanding.location}` : `Types d'emploi a ${editorialLocationLanding.location}`}
 </h2>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
 {editorialLocationLanding.relatedTypeLinks.map((link) => {
 const { canton: targetCanton, slug: targetSlug } = hubLinkRoute(link.href);
 return (
 <a
 key={link.href}
 href={buildPath({ activeTab: 'job-board', ...(targetCanton ? { jobBoardCanton: targetCanton } : {}), jobSlug: targetSlug }, locale)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(targetSlug, targetCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-4 py-3 no-underline hover:border-accent transition-colors"
 >
 <span className="font-semibold text-strong">{link.label}</span>
 <span className="text-sm font-bold text-accent">{link.count}</span>
 </a>
 );
 })}
 </div>
 </section>
 )}

 {editorialLocationLanding.relatedSectorLinks.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {locale === 'it' ? `Settori a ${editorialLocationLanding.location}` : locale === 'en' ? `Sectors in ${editorialLocationLanding.location}` : locale === 'de' ? `Branchen in ${editorialLocationLanding.location}` : `Secteurs a ${editorialLocationLanding.location}`}
 </h2>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
 {editorialLocationLanding.relatedSectorLinks.map((link) => {
 const { canton: targetCanton, slug: targetSlug } = hubLinkRoute(link.href);
 return (
 <a
 key={link.href}
 href={buildPath({ activeTab: 'job-board', ...(targetCanton ? { jobBoardCanton: targetCanton } : {}), jobSlug: targetSlug }, locale)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(targetSlug, targetCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-4 py-3 no-underline hover:border-accent transition-colors"
 >
 <span className="font-semibold text-strong">{link.label}</span>
 <span className="text-sm font-bold text-accent">{link.count}</span>
 </a>
 );
 })}
 </div>
 </section>
 )}

 {catalogFailedNoticeJsx}
 {editorialLandingSections.map((section) => (
 <section key={section.id} id={section.id} className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between gap-4 mb-4">
 <h2 className="text-lg font-bold font-display text-heading">{section.label}</h2>
 <a
 href={jobBoardListPath}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="text-sm font-bold text-accent no-underline hover:underline"
 >
 {editorialLocationLanding.openAllLabel}
 </a>
 </div>
 <div className="space-y-3">
 {renderJobListWithAds(section.jobs, section.id)}
 </div>
 </section>
 ))}
 <JobListEndAd className="mt-4" />
 {authGateModalJsx}
 </div>
 </JobBoardRailShell>
 );
 }

 if (editorialLocationTypeLanding) {
 const { canton: parentCanton, slug: parentSlug } = hubLinkRoute(editorialLocationTypeLanding.parentLocationHref);
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 <section className="rounded-3xl border border-info-border bg-gradient-to-br from-info-subtle via-surface to-success-subtle p-6 sm:p-8">
 <p className="text-xs font-bold uppercase tracking-[0.18em] text-info">
 {editorialLocationTypeLanding.updatedLabel} · {new Date().toLocaleDateString('it-CH')}
 </p>
 <h1 className="mt-3 text-3xl sm:text-4xl font-extrabold font-display tracking-tight text-heading">
 {editorialLocationTypeLanding.heading}
 </h1>
 <p className="mt-4 max-w-4xl text-sm sm:text-base leading-7 text-body">
 {editorialLocationTypeLanding.description}
 </p>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">
 {editorialLocationTypeLanding.intro}
 </p>
 <button
 type="button"
 onClick={() => {
 onJobRouteChange?.(parentSlug, parentCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="mt-4 inline-flex items-center gap-2 rounded-full border border-accent-border px-4 py-2 min-h-[44px] text-sm font-bold text-accent"
 >
 <ArrowLeft className="w-4 h-4" />
 {locale === 'it' ? `Torna a lavoro a ${editorialLocationTypeLanding.location}` : locale === 'en' ? `Back to jobs in ${editorialLocationTypeLanding.location}` : locale === 'de' ? `Zurück zu Jobs in ${editorialLocationTypeLanding.location}` : `Retour aux emplois a ${editorialLocationTypeLanding.location}`}
 </button>
 </section>

 <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-sm text-subtle">
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialLocationTypeLanding.totalJobs}</span> {editorialLocationTypeLanding.countsLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialLocationTypeLanding.latestCount}</span> {editorialLocationTypeLanding.latestLabel}</span>
 </div>

 {editorialLocationTypeLanding.siblingTypeLinks.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {locale === 'it' ? `Altri tipi di lavoro a ${editorialLocationTypeLanding.location}` : locale === 'en' ? `Other job types in ${editorialLocationTypeLanding.location}` : locale === 'de' ? `Weitere Jobtypen in ${editorialLocationTypeLanding.location}` : `Autres types d'emploi a ${editorialLocationTypeLanding.location}`}
 </h2>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
 {editorialLocationTypeLanding.siblingTypeLinks.map((link) => {
 const { canton: targetCanton, slug: targetSlug } = hubLinkRoute(link.href);
 return (
 <a
 key={link.href}
 href={buildPath({ activeTab: 'job-board', ...(targetCanton ? { jobBoardCanton: targetCanton } : {}), jobSlug: targetSlug }, locale)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(targetSlug, targetCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-4 py-3 no-underline hover:border-accent transition-colors"
 >
 <span className="font-semibold text-strong">{link.label}</span>
 <span className="text-sm font-bold text-accent">{link.count}</span>
 </a>
 );
 })}
 </div>
 </section>
 )}

 {catalogFailedNoticeJsx}
 {editorialLandingSections.map((section) => (
 <section key={section.id} id={section.id} className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between gap-4 mb-4">
 <h2 className="text-lg font-bold font-display text-heading">{section.label}</h2>
 <a
 href={jobBoardListPath}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="text-sm font-bold text-accent no-underline hover:underline"
 >
 {editorialLocationTypeLanding.openAllLabel}
 </a>
 </div>
 <div className="space-y-3">
 {renderJobListWithAds(section.jobs, section.id)}
 </div>
 </section>
 ))}
 <JobListEndAd className="mt-4" />
 {authGateModalJsx}
 </div>
 </JobBoardRailShell>
 );
 }

 if (editorialLocationSectorLanding) {
 const { canton: parentCanton, slug: parentSlug } = hubLinkRoute(editorialLocationSectorLanding.parentLocationHref);
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 <section className="rounded-3xl border border-info-border bg-gradient-to-br from-info-subtle via-surface to-success-subtle p-6 sm:p-8">
 <p className="text-xs font-bold uppercase tracking-[0.18em] text-info">
 {editorialLocationSectorLanding.updatedLabel} · {new Date().toLocaleDateString('it-CH')}
 </p>
 <h1 className="mt-3 text-3xl sm:text-4xl font-extrabold font-display tracking-tight text-heading">
 {editorialLocationSectorLanding.heading}
 </h1>
 <p className="mt-4 max-w-4xl text-sm sm:text-base leading-7 text-body">
 {editorialLocationSectorLanding.description}
 </p>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">
 {editorialLocationSectorLanding.intro}
 </p>
 <button
 type="button"
 onClick={() => {
 onJobRouteChange?.(parentSlug, parentCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="mt-4 inline-flex items-center gap-2 rounded-full border border-accent-border px-4 py-2 min-h-[44px] text-sm font-bold text-accent"
 >
 <ArrowLeft className="w-4 h-4" />
 {locale === 'it' ? `Torna a lavoro a ${editorialLocationSectorLanding.location}` : locale === 'en' ? `Back to jobs in ${editorialLocationSectorLanding.location}` : locale === 'de' ? `Zurück zu Jobs in ${editorialLocationSectorLanding.location}` : `Retour aux emplois a ${editorialLocationSectorLanding.location}`}
 </button>
 </section>

 <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-sm text-subtle">
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialLocationSectorLanding.totalJobs}</span> {editorialLocationSectorLanding.countsLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialLocationSectorLanding.latestCount}</span> {editorialLocationSectorLanding.latestLabel}</span>
 </div>

 {editorialLocationSectorLanding.siblingSectorLinks.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {locale === 'it' ? `Altri settori a ${editorialLocationSectorLanding.location}` : locale === 'en' ? `Other sectors in ${editorialLocationSectorLanding.location}` : locale === 'de' ? `Weitere Branchen in ${editorialLocationSectorLanding.location}` : `Autres secteurs a ${editorialLocationSectorLanding.location}`}
 </h2>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
 {editorialLocationSectorLanding.siblingSectorLinks.map((link) => {
 const { canton: targetCanton, slug: targetSlug } = hubLinkRoute(link.href);
 return (
 <a
 key={link.href}
 href={buildPath({ activeTab: 'job-board', ...(targetCanton ? { jobBoardCanton: targetCanton } : {}), jobSlug: targetSlug }, locale)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(targetSlug, targetCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-4 py-3 no-underline hover:border-accent transition-colors"
 >
 <span className="font-semibold text-strong">{link.label}</span>
 <span className="text-sm font-bold text-accent">{link.count}</span>
 </a>
 );
 })}
 </div>
 </section>
 )}

 {catalogFailedNoticeJsx}
 {editorialLandingSections.map((section) => (
 <section key={section.id} id={section.id} className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between gap-4 mb-4">
 <h2 className="text-lg font-bold font-display text-heading">{section.label}</h2>
 <a
 href={jobBoardListPath}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="text-sm font-bold text-accent no-underline hover:underline"
 >
 {editorialLocationSectorLanding.openAllLabel}
 </a>
 </div>
 <div className="space-y-3">
 {renderJobListWithAds(section.jobs, section.id)}
 </div>
 </section>
 ))}
 <JobListEndAd className="mt-4" />
 {authGateModalJsx}
 </div>
 </JobBoardRailShell>
 );
 }

 if (editorialSectorRegionLanding) {
 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 <section className="rounded-3xl border border-info-border bg-gradient-to-br from-info-subtle via-surface to-success-subtle p-6 sm:p-8">
 <p className="text-xs font-bold uppercase tracking-[0.18em] text-info">
 {editorialSectorRegionLanding.updatedLabel} · {new Date().toLocaleDateString('it-CH')}
 </p>
 <h1 className="mt-3 text-3xl sm:text-4xl font-extrabold font-display tracking-tight text-heading">
 {editorialSectorRegionLanding.heading}
 </h1>
 <p className="mt-4 max-w-4xl text-sm sm:text-base leading-7 text-body">
 {editorialSectorRegionLanding.description}
 </p>
 <p className="mt-3 max-w-4xl text-sm leading-7 text-subtle">
 {editorialSectorRegionLanding.intro}
 </p>
 <button
 type="button"
 onClick={() => {
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="mt-4 inline-flex items-center gap-2 rounded-full border border-accent-border px-4 py-2 min-h-[44px] text-sm font-bold text-accent"
 >
 <ArrowLeft className="w-4 h-4" />
 {editorialSectorRegionLanding.openAllLabel}
 </button>
 </section>

 <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-sm text-subtle">
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialSectorRegionLanding.totalJobs}</span> {editorialSectorRegionLanding.countsLabel}</span>
 <span className="hidden sm:inline text-edge" aria-hidden="true">·</span>
 <span className="inline-flex items-baseline gap-1.5"><span className="text-lg font-semibold text-heading">{editorialSectorRegionLanding.latestCount}</span> {editorialSectorRegionLanding.latestLabel}</span>
 </div>

 {editorialSectorRegionLanding.siblingSectorLinks.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {/* BLOCK-B: Regionalize for national expansion — currently hardcodes Ticino/Tessin text */}
 {locale === 'it' ? 'Altri settori in Ticino' : locale === 'en' ? 'Other sectors in Ticino' : locale === 'de' ? 'Weitere Branchen im Tessin' : 'Autres secteurs au Tessin'}
 </h2>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
 {editorialSectorRegionLanding.siblingSectorLinks.map((link) => {
 const { canton: targetCanton, slug: targetSlug } = hubLinkRoute(link.href);
 return (
 <a
 key={link.href}
 href={buildPath({ activeTab: 'job-board', ...(targetCanton ? { jobBoardCanton: targetCanton } : {}), jobSlug: targetSlug }, locale)}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.(targetSlug, targetCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-4 py-3 no-underline hover:border-accent transition-colors"
 >
 <span className="font-semibold text-strong">{link.label}</span>
 <span className="text-sm font-bold text-accent">{link.count}</span>
 </a>
 );
 })}
 </div>
 </section>
 )}

 {catalogFailedNoticeJsx}
 {editorialLandingSections.map((section) => (
 <section key={section.id} id={section.id} className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between gap-4 mb-4">
 <h2 className="text-lg font-bold font-display text-heading">{section.label}</h2>
 <a
 href={jobBoardListPath}
 onClick={(e) => {
 e.preventDefault();
 onJobRouteChange?.('', jobBoardReturnCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 }}
 className="text-sm font-bold text-accent no-underline hover:underline"
 >
 {editorialSectorRegionLanding.openAllLabel}
 </a>
 </div>
 <div className="space-y-3">
 {renderJobListWithAds(section.jobs, section.id)}
 </div>
 </section>
 ))}
 <JobListEndAd className="mt-4" />
 {authGateModalJsx}
 </div>
 </JobBoardRailShell>
 );
 }

 // Bridge pages (previousSlugs) now serve full content — selectedJob resolves
 // via bridgeTargetSlug above. No redirect or interstitial needed.

 if (initialJobSlug && !selectedJob && !companySlugFilter && !locationSlugFilter && !searchSlugFilter) {
 // Drop a stale noindex an earlier SPA navigation left behind — but never
 // the one the static HTML shipped for this URL: an expired or orphan offer
 // is noindex by build-time decision, and lifting it at hydration made those
 // pages indexable (2026-10 audit). See services/seo/staticHeadAuthority.ts.
 clearSpaNoindex();
 // Bridge-in-flight guard: show skeleton instead of flashing JobOrphanView
 // ("Questo annuncio non è più disponibile") during the resolution window.
 // Two cases:
 //   (a) Map loaded, slug is a real job → bridge fetch still in flight.
 //   (b) The slug's shard (or the full map) not yet loaded → can't confirm
 //       orphan status yet. This covers slugs whose prefix (recherche-,
 //       page-, …) made the router boot skip the eager shard fetch. Without
 //       this branch the guard was blind: getJobMetaForSlug returned
 //       undefined and JobOrphanView flashed before the bridge effect could
 //       resolve.
 // In both cases bridgeFetchAttempted being set (finally block) clears the
 // skeleton after the bridge effect has ensured the slug's shard.
 const bridgeTargetForRender = bridgeTargetSlug || initialJobSlug;
 const bridgeMeta = getJobMetaForSlug(bridgeTargetForRender);
 if ((bridgeMeta?.id || !isJobSlugReady(bridgeTargetForRender)) && bridgeFetchAttempted !== bridgeTargetForRender) {
 return <SkeletonJobDetail />;
 }
 // Expired: slug found in expired-jobs.json — show metadata + sign-in + related
 if (expiredJobLoading) return <SkeletonJobDetail />;
 if (expiredJob) {
 return (
 <JobExpiredView
 job={expiredJob}
 /* The first-page sample that paints before the full pool would offer other
    jobs and swap them under the finger: wait for the authoritative index. */
 relatedJobs={fullLoadPending ? [] : relatedJobsForNotFound}
 onBack={backToList}
 hasAccess={hasAccess}
 authLoading={authLoading}
 totalActiveJobs={jobs.length}
 onNavigateToCompany={(slug, canton) => { onJobRouteChange?.(slug, canton); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
 activeJobs={sortedJobs}
 onNavigateToJob={(slug, canton) => { onJobRouteChange?.(slug, canton || getJobMetaForSlug(slug)?.canton); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
 />
 );
 }
 // Orphan: GSC slug / legacy URL with no data — show derived title + sign-in
 return (
 <JobOrphanView
 slug={initialJobSlug}
 canton={initialFilterCanton}
 findActiveJob={(slug) => {
 const job = sortedJobs.find((j) => j.slug === slug || Object.values(j.slugByLocale ?? {}).includes(slug));
 return job ?? null;
 }}
 onBack={backToList}
 hasAccess={hasAccess}
 authLoading={authLoading}
 totalActiveJobs={jobs.length}
 activeJobs={sortedJobs}
 onNavigateToJob={(slug, canton) => { onJobRouteChange?.(slug, canton || getJobMetaForSlug(slug)?.canton); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
 />
 );
 }

 /**
  * CompanyAlert (#5012) — «Segui questa azienda» on the job detail, on BOTH
  * surfaces this component renders: the unlocked detail and the `!hasAccess`
  * gate.
  *
  * It used to exist only in the unlocked branch, so the CTA was invisible to
  * exactly the visitor phase 2's anonymous email-capture was built for.
  * Measured live 2026-08-06, logged out, three job pages: the chunk was
  * downloaded and rendered nothing, because `if (!hasAccess) return <gate/>`
  * returns before its call site. The component's own comment claimed the
  * opposite ("Nor is it gated on a session any more"), which is how it passed
  * review — the gating was in this file's control flow, 1200 lines above, not
  * in any `userId &&` test near the component.
  *
  * The wiring (session, analytics, cache invalidation) lives in
  * components/community/CompanyFollowCta.tsx because JobOrphanView and
  * JobExpiredView draw their own gates and need the same CTA — four call sites
  * is where a copied invocation starts drifting.
  */
 const companyFollowCta = (
   job: JobListing,
   surface: 'company_follow_button' | 'company_follow_gate',
 ) => (
   // Reserve space if a descendant suspends; the inline CTA itself is eager.
   <Suspense fallback={<CompanyFollowPlaceholder />}>
     <CompanyFollowCta
       company={String(job.company || '')}
       companyKey={job.companyKey ?? null}
       locale={locale}
       surface={surface}
       sourceJobSlug={job.slug ?? null}
       sourceJobUrl={job.url ?? null}
       sourceJobTitle={job.title ?? null}
       userId={userId}
       email={userEmail}
     />
   </Suspense>
 );

 if (selectedJob) {
 if (!isCrawlerVisitor && (!authResolved || newsletterAutologinInFlight)) {
 // Use a layout-matching skeleton instead of a tiny spinner to prevent CLS:
 // the spinner occupies ~80px but the full detail layout is 800-1200px,
 // causing a large measurable layout shift when auth resolves.
 // Also hold it while a newsletter autologin is exchanging so the gate never
 // flashes before the imminent sign-in lands.
 // On the page the visitor landed on, the offer in the served HTML (H1, text,
 // related offers) stays instead: the session check can take seconds.
 return <StaticPageView fallback={<SkeletonJobDetail />} />;
 }
 if (!hasAccess) {
 const localizedTitle = sanitizeJobTitle(localizedJobDisplayTitle(selectedJob, locale));
 const companyName = selectedJob.company;
 const jobLocation = selectedJob.location || '';
 const jobCategory = selectedJob.category || '';
 const gateSalary = formatSalary(selectedJob, locale);
 const gateContractKey = contractTranslationKey(selectedJob);
 const gatePosted = daysSincePosted(selectedJob.displayPostingDate);
 const gateIsNew = isNewJob(selectedJob);
 const logoUrl = cdnImageUrl(resolveCompanyLogoUrl(selectedJob));
 const publicDescription = selectedJob.descriptionByLocale?.[locale] ?? selectedJob.description ?? '';
 const descriptionPreview = selectedJob.descriptionPreview || jobDescriptionPreview(publicDescription);
 const descriptionPending = !publicDescription
 && (enrichmentLoading || (!resolvedJobDetail.has(selectedJob.id) && !jobDetailCache.has(selectedJob.id)));
 // jobgate-v7: the only arm difference is whether the separate viewers popup
 // is enabled. The gate itself keeps the promoted tinted treatment.
 const gateSkin = jobGateSkin(jobGate.arm);
 const inlineEmailForm = (
 <form
 onSubmit={(e) => {
 e.preventDefault();
 const ctx = buildJobTrackingContext(selectedJob);
 Analytics.trackJobAuthGate('method_click', {
  surface: 'inline',
  method: 'email',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: ctx.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_method_click', {
  method: 'email',
  ...ctx,
  surface: 'inline',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: ctx.jobSlug,
 });
 void handleInlineEmailAccess(selectedJob);
 }}
 className="mt-3 space-y-2"
 >
 <LinkedInReturnEmailHint visible={linkedinReturnFailed} />
 <EmailInput
 value={emailInput}
 onChange={setEmailInput}
 placeholder={t('jobBoard.authGateEmailPlaceholder')}
 className={gateSkin.emailInput}
 />
 {/* The promoted tinted skin keeps the CTA enabled on an empty field: the input is
     `required`, so the browser stops the submit and focuses it. */}
 <button
 type="submit"
 disabled={authBusy !== null || (gateSkin.emailSubmitDisabledWhenEmpty && !emailInput.trim())}
 className={gateSkin.emailSubmit}
 >
 {authBusy === 'email' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
 {t('jobBoard.gate.emailCta')}
 </button>
 </form>
 );
 const gateCompanySlug = buildCompanySearchSlug(selectedJob.company, selectedJob.companyKey, locale);
 const gateJobCanton = resolveJobCanton(selectedJob);
 const gateCompanyHref = buildPath({ activeTab: 'job-board' as any, jobBoardCanton: gateJobCanton, jobSlug: gateCompanySlug }, locale);
 // City link is ALWAYS canton-semantic: /cerca-lavoro-<canton>/<città>/ for
 // EVERY canton (incl. TI) — a city must never sit under a foreign section
 // (e.g. Zürich under /cerca-lavoro-ticino/ is semantically wrong). Known
 // municipality of the canton → canton city hub; otherwise the canton board
 // root (still the correct canton, never the legacy TI location filter).
 // Page richness for low-job cantons/cities is governed downstream by the
 // few-results expansion rules, not by the link target.
 const gateCitySlug = jobLocation && !isMultiLocation(jobLocation)
 ? normalizeCitySlug(selectedJob.addressLocality || jobLocation)
 : '';
 const gateCityHub = !!(gateCitySlug && isKnownCityHub(gateCitySlug, gateJobCanton));
 const gateLocationHref = !jobLocation
 ? ''
 : (gateCityHub
 ? buildPath({ activeTab: 'job-board' as any, jobBoardCanton: gateJobCanton, jobSlug: gateCitySlug }, locale)
 : buildPath({ activeTab: 'job-board' as any, jobBoardCanton: gateJobCanton }, locale));
 const openGateCompanyFilter = (e: React.MouseEvent<HTMLAnchorElement>) => {
 e.preventDefault();
 e.stopPropagation();
 e.nativeEvent.stopImmediatePropagation?.();
 Analytics.trackSelectContent('job_board_company_filter_open', selectedJob.company);
 // Full navigation to the static company hub — see openCompanyFilter note.
 window.location.assign(gateCompanyHref.split('?')[0]);
 };

 return (
 <div className="space-y-5">
 <JobDetailBreadcrumbs locale={locale} job={selectedJob} title={localizedTitle} onSectionClick={backToList} />

 {conciergeAction.active && <div className="rounded-xl border border-accent-border bg-accent-subtle p-4 text-sm leading-6 text-body" role="status">
  <p>{t(conciergeAction.error || (conciergeAction.busy ? 'jobBoard.concierge.acceptingProposal' : 'jobBoard.concierge.proposalDetailContext'))}</p>
  {conciergeAction.serviceHref && <a href={conciergeAction.serviceHref} className="mt-1 inline-flex min-h-[44px] items-center font-semibold text-accent hover:underline">{t('jobBoard.concierge.backToService')}</a>}
 </div>}
 {authPendingNoticeJsx}

 {/* 3-column rail grid: left rail | gate body | right rail. Re-enables the
     full-height desktop side rails on the auth-gate view (matching the active
     job-detail + expired/orphan layouts), shrinking the central gate content
     on desktop (xl+) to host the half-page creatives. Rails widen 180px→300px
     at xlw (≥1400) and only serve there; below xl it's a single column.
     NOTE: overrides the FRO-2026-04-26 prune (rails earned €0.06–0.10 RPM on
     the gate) per explicit owner request. */}
 <div className={RAIL_GRID_CLASS_X} style={railStyle}>

 {/* ── Left Rail (desktop xl only) ── */}
 <aside className={RAIL_ASIDE_CLASS_X}>
 <Suspense fallback={null}><ArticleRailAdStack side="left" onEmptyResolved={onLeftEmptyResolved} /></Suspense>
 </aside>

 {/* ── Center gate content ── */}
 <div className="space-y-4">

 {/* Job header — always visible */}
 <div className="rounded-stripe border border-edge bg-surface p-4 sm:p-5" data-no-auto-ads="inside" onCopy={handleGateCopy}>
 <div className="flex items-start gap-4">
 {logoUrl && (
 <img
 src={logoUrl}
 alt={companyName}
 width={48}
 height={48}
 className="w-12 h-12 rounded-lg object-contain bg-surface-alt flex-shrink-0"
 decoding="async"
 onError={handleCompanyLogoError}
 />
 )}
 <div className="flex-1 min-w-0">
 <h1 className="text-xl font-bold font-display text-heading leading-tight break-words [hyphens:auto]">{localizedTitle}</h1>
 <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1.5 text-sm leading-tight text-subtle">
 <a
 href={gateCompanyHref}
 onClickCapture={openGateCompanyFilter}
 className="inline-flex min-h-[44px] items-center gap-1 px-2 py-1 hover:text-accent hover:underline underline-offset-2 transition-colors"
 ><Building2 size={14} />{companyName}</a>
 {jobLocation && gateLocationHref && (
 <a
 href={gateLocationHref}
 onClick={(e) => {
 e.preventDefault();
 applySearchQuery('');
 // Soft-nav via onJobRouteChange keeps staticOverlay false so the canton
 // city hub / canton list renders in React without a blank-page flash.
 onJobRouteChange?.(gateCityHub ? gateCitySlug : '', gateJobCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 Analytics.trackSelectContent('job_board_location_filter_open', jobLocation);
 }}
 className="inline-flex min-h-[44px] items-center gap-1 px-2 py-1 hover:text-accent hover:underline underline-offset-2 transition-colors"
 ><MapPin size={14} />{jobLocation}</a>
 )}
 {jobLocation && !gateLocationHref && <span className="inline-flex items-center gap-1"><MapPin size={14} />{jobLocation}</span>}
 {jobCategory && jobCategory !== 'other' && (
 <span className="inline-flex items-center gap-1"><Briefcase size={14} />{t(categoryTranslationKey(selectedJob))}</span>
 )}
 {gateSalary && <span className="inline-flex items-center gap-1 font-semibold text-success"><Banknote size={14} />{gateSalary}</span>}
 {gateContractKey && <span className="inline-flex items-center gap-1"><Clock size={14} />{t(gateContractKey)}</span>}
 <span className={`inline-flex items-center gap-1${gateIsNew ? ' font-semibold text-accent' : ''}`}><Calendar size={14} />{gatePosted}</span>
 </div>
 <JobListingHints job={selectedJob} locale={locale as Locale} beforeSignIn />
 </div>

 {/* Save toggle, same node and same corner as the unlocked header. It was
     missing from this branch entirely, so the ONE surface where the reader
     has no account — the only reader who cannot come back to the ad from a
     saved list — was also the only one with no way to keep it. Anonymous
     taps never write: handleToggleSave stashes the intent in
     services/pendingSaveJob.ts and opens the sign-in modal, which is the
     account-gating path #4466 already built, and the replay effect saves
     for real once sign-in completes (in this tab or a fresh one). */}
 <button
 type="button"
 onClick={() => handleToggleSave(selectedJob, 'detail_gate')}
 aria-pressed={savedJobIds.has(selectedJob.id)}
 aria-label={savedJobIds.has(selectedJob.id) ? t('jobBoard.save.saved') : t('jobBoard.save.cta')}
 className={`shrink-0 justify-center min-w-[44px] px-2.5 sm:px-3 py-2 min-h-[44px] rounded-full inline-flex items-center gap-1.5 text-xs font-semibold border transition-colors ${
 savedJobIds.has(selectedJob.id)
 ? 'bg-accent-subtle text-accent border-accent-border'
 : 'bg-surface/90 text-subtle border-edge hover:text-accent hover:border-accent-border'
 }`}
 >
 <Bookmark className={`w-3.5 h-3.5 ${savedJobIds.has(selectedJob.id) ? 'fill-current' : ''}`} aria-hidden="true" />
 <span className="hidden sm:inline">{savedJobIds.has(selectedJob.id) ? t('jobBoard.save.saved') : t('jobBoard.save.cta')}</span>
 </button>
 </div>
 {/* The employer's evergreen hub — the ONE destination a logged-out reader
     can reach from this gate without signing in, and the only link here
     that survives this ad expiring. Same component, same placement (under
     the title block) as JobExpiredView and JobOrphanView; it renders null
     unless the build proved a hub exists for this employer. */}
 <EmployerHubCta company={selectedJob.company} companyKey={selectedJob.companyKey} locale={locale as Locale} proof={seededEmployerHub} />
 {/* The anonymous preview has one text budget; requirements remain behind access. */}
 {candidateProposalJobPanel}
 <section className="mt-4 space-y-3" aria-label={t('jobBoard.descriptionHeading')} data-testid="job-public-description" data-job-description-preview>
  {descriptionPreview ? <p className={gateSkin.previewFade ? 'text-sm leading-relaxed text-body mask-b-from-30%' : 'text-sm leading-relaxed text-body'}>{descriptionPreview}</p> : (
   // Keep the empty-description slot stable when enrichment settles without a
   // public description. Otherwise the settled fallback collapses the space
   // reserved by the loading skeleton and shifts the auth gate upward.
   <div className="min-h-[160px]">
    {descriptionPending ? (
     <div className="space-y-3" aria-busy="true"><SkeletonLine height="h-4" /><SkeletonLine height="h-4" /><SkeletonLine height="h-4" /></div>
    ) : <p className="text-sm text-subtle">{t('jobBoard.gate.descriptionUnavailable')}</p>}
   </div>
  )}
 </section>

 {/* Auth gate — embedded inline for all viewports (no extra click needed).
     jobgate-v7 arms keep the same presentation through `gateSkin`
     (components/community/jobGateSkin.ts). */}
 {(() => {
 const gateHeading = (
 <h2 className={gateSkin.heading}>
 <Eye className={gateSkin.headingIcon} aria-hidden="true" />
 <span>{t('jobBoard.gate.applicationTitle')}</span>
 </h2>
 );
 const gateExplanation = (
 <>
 <p className={gateSkin.subtitle}>{t('jobBoard.gate.subtitle')}</p>

 {/* Trust signals — 2 lines at text-sm. text-xs is reserved for metadata
 per the project's design context (.impeccable.md). */}
 <ul className={gateSkin.trustList}>
 <li className="flex items-center gap-2">
 <CheckCircle2 size={14} className={gateSkin.trustIcon} aria-hidden="true" />
 <span>{locale === 'it' ? 'Gratis · Per sempre' : locale === 'de' ? 'Kostenlos · Für immer' : locale === 'fr' ? 'Gratuit · Pour toujours' : 'Free · Forever'}</span>
 </li>
 <li className="flex items-center gap-2">
 <Shield size={14} className={gateSkin.trustIcon} aria-hidden="true" />
 <span>{t('jobBoard.gate.privacyNote')}</span>
 </li>
 </ul>
 </>
 );
 const gateConsent = (
 <EmailConsentCheckbox
  consentKey="communicationsOptIn"
  locale={locale}
  className="mt-3 text-xs text-muted leading-relaxed"
  noticeClassName={gateSkin.consentNotice ?? undefined}
 />
 );
 // Social proof — keep one short line
 const gateSocialProof = jobs.length > 0 && (
 <p className={gateSkin.socialProof}>
 {jobs.length.toLocaleString()}+ {locale === 'it' ? 'annunci disponibili' : locale === 'de' ? 'verfügbare Stellenangebote' : locale === 'fr' ? 'offres disponibles' : 'listings available'}
 </p>
 );
 const gateActions = (
 <div className={gateSkin.actionsFirst ? 'space-y-3' : 'mt-4 space-y-3'}>
 {/* One fixed 44px slot for the Google control (CLS). GIS re-renders its
     iframe at ~80px before settling at 44px, and the fallback used to be
     stacked UNDER the GIS container and removed on readiness: both moved
     everything below the gate by 36-52px. The fallback now overlays the
     GIS container inside the same box, so readiness swaps pixels only. */}
 <div className="relative h-[44px]" data-google-signin-slot>
 <div ref={inlineGoogleButtonRef} className="absolute inset-0 flex w-full items-center justify-center overflow-hidden rounded-stripe" />
 {!inlineGoogleButtonReady && (
 <div className="absolute inset-0">
 <button
 type="button"
 onClick={() => {
 const ctx = buildJobTrackingContext(selectedJob);
 Analytics.trackJobAuthGate('method_click', {
  surface: 'inline',
  method: 'google',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: ctx.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_method_click', {
  method: 'google',
  ...ctx,
  surface: 'inline',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: ctx.jobSlug,
 });
 void handleAuthAndOpen('google', 'inline');
 }}
 disabled={authBusy !== null}
 className={gateSkin.googleFallbackButton}
 >
 {authBusy === 'google' ? <Loader2 className="w-4 h-4 animate-spin" /> : (
 <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
 <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
 <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
 <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
 <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
 </svg>
 )}
 {t('newsletter.popup.googleSignIn')}
 </button>
 </div>
 )}
 </div>
 {linkedInAvailable !== false && (
 <button
 type="button"
 disabled={authBusy !== null}
 onClick={() => {
 const job = selectedJob;
 if (job) {
 const ctx = buildJobTrackingContext(job);
 Analytics.trackJobAuthGate('method_click', {
  surface: 'inline',
  method: 'linkedin',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: ctx.jobSlug,
 });
 Analytics.trackJobAuthFunnel('auth_method_click', {
  method: 'linkedin',
  ...ctx,
  surface: 'inline',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: ctx.jobSlug,
 });
 setAuthBusy('linkedin');
 saveAuthJobContext({
  slug: job.slug,
  company: job.company,
  title: sanitizeJobTitle(jobDisplayTitle(job)),
  location: job.location,
  category: job.category,
  searchQuery: searchQuery.trim() || null,
  surface: 'inline',
  variant: gateVariant,
  experimentId: gateExperimentId,
 });
 const jobSlug = deriveLocalizedJobSlug(job, locale);
 const section = getJobBoardSectionSlug(locale);
 const prefix = locale === 'it' ? '' : `/${locale}`;
 signInWithLinkedIn(`${prefix}/${section}/${jobSlug}/`.replace(/\/+/g, '/'))
 .catch(() => setAuthBusy(null));
 } else {
 setAuthBusy('linkedin');
 signInWithLinkedIn().catch(() => setAuthBusy(null));
 }
 }}
 className={`${gateSkin.linkedInButton}${linkedInPendingClass(linkedInAvailable)}`}
 >
 {authBusy === 'linkedin' ? <Loader2 className="w-4 h-4 animate-spin" /> : (
 <svg className={gateSkin.linkedInIcon ? `w-4 h-4 ${gateSkin.linkedInIcon}` : 'w-4 h-4'} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
 )}
 {locale === 'it' ? 'Continua con LinkedIn' : locale === 'de' ? 'Mit LinkedIn fortfahren' : locale === 'fr' ? 'Continuer avec LinkedIn' : 'Continue with LinkedIn'}
 </button>
 )}
 {/* Email — wrapped in <details open>: default expanded so we don't lose
 the email-preferring segment, but social-first users can collapse it
 to remove the form's vertical footprint from their decision flow. */}
 <details open className="group">
 <summary className="flex items-center gap-3 cursor-pointer list-none py-1 -my-1 [&::-webkit-details-marker]:hidden">
 <div className={gateSkin.divider} />
 <span className={gateSkin.dividerLabel}>
 {t('jobBoard.authGateOrEmail')}
 <ChevronDown size={14} className="transition-transform duration-200 group-open:rotate-180" aria-hidden="true" />
 </span>
 <div className={gateSkin.divider} />
 </summary>
 {inlineEmailForm}
 </details>
 </div>
 );
 const gateError = authError && <p className={gateSkin.authError}>{authError}</p>;
 return (
 <div
 id="job-auth-gate"
 role="region"
 aria-label={t('jobBoard.gate.title')}
 className={gateSkin.container}
 data-jobgate-arm={jobGate.enrolled ? jobGate.arm : undefined}
 >
 {gateSkin.headerBand ? (
 <>
 <div className={gateSkin.headerBand}>{gateHeading}</div>
 <div className={gateSkin.body}>
 {gateActions}
 {gateConsent}
 {gateExplanation}
 {gateSocialProof}
 {gateError}
 </div>
 </>
 ) : (
 <>
 {gateHeading}
 {gateExplanation}
 {gateConsent}
 {gateSocialProof}
 {gateActions}
 {gateError}
 </>
 )}
 </div>
 );
 })()}
 </div>

 {/* AdSense — below auth gate form */}
 {AD_SLOTS.JOBDETAIL_AUTH_GATE.slot && (
 <AdSenseBanner
 adSlot={AD_SLOTS.JOBDETAIL_AUTH_GATE.slot}
 adFormat={AD_SLOTS.JOBDETAIL_AUTH_GATE.format}
 fullWidthResponsive={AD_SLOTS.JOBDETAIL_AUTH_GATE.fullWidthResponsive}
 // 32px to what follows. Below xl this margin collapses with the 20px of the
 // parent's space-y-5; from xl the column is a grid item and the two add up.
 className="mt-8 mb-8 xl:mb-3"
 />
 )}
 </div>

 {/* ── Right Rail (desktop xl only) ── */}
 <aside className={RAIL_ASIDE_CLASS_X}>
 <Suspense fallback={null}><ArticleRailAdStack side="right" onEmptyResolved={onRightEmptyResolved} /></Suspense>
 </aside>

 </div>

 {similarTopJsx}
 {companyFollowCta(selectedJob, 'company_follow_gate')}
 {/* Company banner — gate view */}
 <a
 href={gateCompanyHref}
 onClickCapture={openGateCompanyFilter}
 className="block rounded-xl border border-edge bg-surface-alt/50 p-4 hover:border-accent-border hover:bg-surface-raised/70 transition-colors"
 >
 <div className="flex items-start gap-3">
 <div className="w-10 h-10 rounded-lg bg-surface border border-edge flex items-center justify-center overflow-hidden shrink-0">
 {logoUrl ? (
 <img
 src={logoUrl}
 alt={`Logo ${companyName}`}
 className="w-7 h-7 object-contain"
 width={28}
 height={28}
 loading="lazy"
 onError={handleCompanyLogoError}
 />
 ) : (
 <Building2 className="w-4 h-4 text-muted" />
 )}
 </div>
 <div className="min-w-0">
 <h3 className="text-sm font-bold text-heading">{t('jobBoard.companyHeading')}</h3>
 <p className="text-sm text-subtle mt-1">
 {companyName} · {jobLocation} ({selectedJob.canton})
 </p>
 <p className="text-sm text-muted mt-2">
 {COMPANY_MONITORING_COPY[locale]}
 </p>
 </div>
 </div>
 </a>


 {/* Similar jobs — gate view (listing-style cards) */}
 {relatedJobs.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">{t('jobBoard.relatedTitle')}</h2>
 <div className="space-y-2">
 {relatedJobs.flatMap((job, relIdx) => {
 const jobHref = buildJobPath(job);
 const jobLogo = companyLogoUrl(job);
 const jobSalary = formatSalary(job, locale);
 const card = (
 <article
 key={buildListingDedupKey(job)}
 className={`relative rounded-xl border p-3 sm:p-4 transition-colors min-h-[72px] ${
 job.featured
 ? 'border-warning-border bg-warning-subtle hover:border-warning'
 : 'border-edge bg-surface/50 hover:border-accent-border'
 }`}
 >
 <JobSaveButton job={toSaveableJob(job)} surface="card_similar" />
 <a
 ref={jobLinkRef}
 href={jobHref}
 onClick={(e) => {
 if (selectedJob) {
 Analytics.trackJobMatchSimilarClick(
 selectedJob.slug || '',
 job.slug || '',
 describeSimilarJobMatchReason(selectedJob, job),
 relIdx,
 );
 }
 openDetail(job, false, e);
 }}
 className="block pr-9 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
 >
 <div className="flex items-start gap-3">
 <div className="w-10 h-10 sm:w-14 sm:h-14 rounded-lg bg-surface-raised flex items-center justify-center overflow-hidden border border-edge shrink-0">
 {jobLogo ? (
 <img src={jobLogo} alt={`Logo ${job.company}`} className="w-7 h-7 sm:w-10 sm:h-10 object-contain" width={40} height={40} loading="lazy" onError={handleCompanyLogoError} />
 ) : (
 <Building2 className="w-5 h-5 text-muted" />
 )}
 </div>
 <div className="min-w-0 flex-1">
 <h3 className="text-sm sm:text-base font-bold text-heading leading-tight">
 {sanitizeJobTitle(localizedJobDisplayTitle(job, locale))}
 </h3>
 <p className="text-xs sm:text-sm text-subtle mt-0.5 line-clamp-2">
 {job.company} · {isMultiLocation(job.location) ? t('jobBoard.location.multiLocation') : formatJobLocation(job.location, job.canton, locale)}
 </p>
 {Boolean((job as any).copies && Array.isArray((job as any).copies) && (job as any).copies.length > 0) && (
 <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted">
 <span className="font-medium text-subtle">Altre sedi:</span>
 {((job as any).copies as Array<{ location?: string; canton?: string; city?: string }>).slice(0, 3).map((copy, cIdx) => (
 <span key={cIdx} className="px-1.5 py-0.5 rounded bg-surface-raised border border-edge font-medium">
 {copy.location || copy.canton || copy.city}
 </span>
 ))}
 {((job as any).copies as Array<unknown>).length > 3 && (
 <span className="text-accent font-semibold">+{((job as any).copies as Array<unknown>).length - 3}</span>
 )}
 </div>
 )}
 {jobSalary && (
 <span className="mt-1 inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-success">
 <Banknote className="w-3.5 h-3.5" />
 {jobSalary}
 </span>
 )}
 </div>
 </div>
 <div className="mt-2 sm:mt-3 flex flex-wrap items-center gap-2 sm:gap-1.5 text-xs text-muted">
 <span className="inline-flex items-center gap-1">
 <MapPin className="w-3 h-3" />
 {isMultiLocation(job.location) ? t('jobBoard.location.multiLocation') : job.location}
 </span>
 {contractTranslationKey(job) && <span className="px-1.5 py-0.5 rounded bg-surface-raised text-subtle">
 {t(contractTranslationKey(job)!)}
 </span>}
 <span className="inline-flex items-center gap-1">
 <Clock className="w-3 h-3" />
 {daysSincePosted(job.displayPostingDate)}
 </span>
 </div>
 </a>
 </article>
 );
 const nodes: React.ReactNode[] = [card];
 // One in-feed ad after every Nth related card (shared `shouldPlaceInfeedAd`
 // cadence), never after the last — same as the crawler-visible related grid
 // above. This `space-y-2` stack is the gated (`!hasAccess`) human surface;
 // `renderInfeedAd` already wraps the ad as a full-width block (no col-span).
 if (relIdx + 1 < relatedJobs.length && shouldPlaceInfeedAd(relIdx + 1)) {
 nodes.push(renderInfeedAd(`relgate-${relIdx}`));
 }
 return nodes;
 })}
 </div>
 </section>
 )}
 <StaticOfferLinks hasRelatedOffers={relatedJobs.length > 0} />
 {/* AdSense — end multiplex, after the page content so the two units never stack */}
 {AD_SLOTS.AUTHGATE_END_MULTIPLEX.slot && (
 <AdSenseBanner
 adSlot={AD_SLOTS.AUTHGATE_END_MULTIPLEX.slot}
 adFormat={AD_SLOTS.AUTHGATE_END_MULTIPLEX.format}
 className="mt-8"
 />
 )}
 {/* Anonymous visitors return from the gated detail branch before the
     unlocked-detail prompt mount, so keep this surface reachable here too. */}
 {jobViewersActivityPromptJsx}
 </div>
 );
 }

 const normalizeDescriptionForCanonicalParser = (raw?: string): string => String(raw || '')
 .replace(/\r/g, '\n')
 .replace(/<br\s*\/?>/gi, '\n')
 .replace(/<\/(p|li|h1|h2|h3|h4|div)>/gi, '\n')
 .replace(/<[^>]+>/g, ' ')
 .replace(/&nbsp;/gi, ' ')
 .replace(/([^#\n])\s*##+\s*/g, '$1\n## ')
 .replace(/(^|\n)\s*#\s+/g, '$1## ')
 .replace(/\s+(Profilo:|Condizioni per la partecipazione al concorso:|Condizioni per la partecipazione:|Per ulteriori informazioni\b|Contatto:|Interessat[oa]\?)/gi, '\n\n$1')
 .replace(/\s+[•·▪◦]\s+/g, '\n- ')
 .replace(/\s+-\s+(?=[A-ZÀ-ÖÙ-Ü])/g, '\n- ')
 .replace(/;\s+(?=[A-ZÀ-ÖÙ-Ü])/g, ';\n')
 .replace(/\n{3,}/g, '\n\n')
 .trim();
 const localizedDescription = selectedJob.descriptionByLocale?.[locale];
 const fallbackDescription = selectedJob.description;
 const descriptionCandidate = localizedDescription || fallbackDescription;
 const description = normalizeDescriptionForCanonicalParser(descriptionCandidate);
 const requirements = selectedJob.requirementsByLocale?.[locale] ?? selectedJob.requirements;
 const requirementList = sanitizeRequirementTokens(Array.isArray(requirements) ? requirements : []);
 const salary = formatSalary(selectedJob, locale);
 const logo = companyLogoUrl(selectedJob);
 const canonicalCopy = getCanonicalCopy(locale);
 const canonicalContent = readCanonicalLocaleContent(selectedJob, locale, description, requirementList);
 const canonicalSummary = canonicalContent.summary.length > 0
 ? canonicalContent.summary
 : detailParagraphs.slice(0, 2);
 const canonicalRequirements = canonicalContent.requirements.length > 0
 ? canonicalContent.requirements
 : requirementList;
 const canonicalHighlights = cleanHighlightChips(
 canonicalContent.highlights.length > 0
 ? canonicalContent.highlights
 : cleanCanonicalItems([
 ...canonicalContent.responsibilities.slice(0, 3),
 ...canonicalRequirements.slice(0, 2),
 ...canonicalContent.benefits.slice(0, 2),
 ], 7),
 6
 );
 const canonicalExtraSections = canonicalContent.sections.filter((section) => {
 const id = String(section.id || '').toLowerCase();
 return !['responsibilities', 'requirements', 'benefits', 'process', 'overview', 'summary'].includes(id);
 });
 const canonicalContactSections = canonicalExtraSections.filter((section) => {
 const scope = `${String(section.id || '')} ${String(section.heading || '')}`.toLowerCase();
 return /contatt|contact|kontakt|coordina|referent/.test(scope);
 });
 const canonicalResidualSections = canonicalExtraSections.filter((section) => !canonicalContactSections.includes(section));
 const relatedSearches = buildRelatedSearches({
 job: selectedJob,
 locale,
 summary: canonicalSummary,
 requirements: canonicalRequirements,
 aiKeywords: canonicalContent.keywords,
 }).filter((term) => sortedJobs.some((job) => indexedQueryMatch(job, term)));
 // Dedup bullets globally across all timeline sections: when AI enrichment
 // populates the same item into multiple sections (S4 visual duplication
 // observed on the casale "Lavora con noi" page where the same filler line
 // appeared as responsibility, benefit AND process step), keep the first
 // occurrence and drop later duplicates. Match is whitespace/punctuation
 // insensitive.
 const timelineDedupKey = (s: string): string =>
 String(s || '')
 .toLowerCase()
 .replace(/[\p{P}\p{S}]+/gu, ' ')
 .replace(/\s+/g, ' ')
 .trim();
 const seenBullets = new Set<string>();
 const dedupBullets = (items: string[]): string[] => {
 const out: string[] = [];
 for (const item of items) {
 const key = timelineDedupKey(item);
 if (!key || seenBullets.has(key)) continue;
 seenBullets.add(key);
 out.push(item);
 }
 return out;
 };
 const dedupResponsibilities = dedupBullets(canonicalContent.responsibilities);
 const dedupRequirementsList = dedupBullets(canonicalRequirements);
 const dedupBenefits = dedupBullets(canonicalContent.benefits);
 const dedupProcess = dedupBullets(canonicalContent.process);
 const timelineSections = [
 ...(dedupResponsibilities.length > 0
 ? [{ id: 'responsibilities', heading: canonicalCopy.responsibilities, paragraphs: [], bullets: dedupResponsibilities }]
 : []),
 ...(dedupRequirementsList.length > 0
 ? [{ id: 'requirements', heading: canonicalCopy.requirements, paragraphs: [], bullets: dedupRequirementsList }]
 : []),
 ...(dedupBenefits.length > 0
 ? [{ id: 'benefits', heading: canonicalCopy.benefits, paragraphs: [], bullets: dedupBenefits }]
 : []),
 ...(dedupProcess.length > 0
 ? [{ id: 'process', heading: canonicalCopy.process, paragraphs: [], bullets: dedupProcess }]
 : []),
 ...canonicalContactSections,
 ...canonicalResidualSections,
 ];
 const hybridLayoutEnabled = false;
 const applyMode = (selectedJob as { applyMode?: string }).applyMode;
 const isInHouseApply = applyMode === 'in_house' || applyMode === 'forward_email';
 const renderApplicationIntentConsent = (className = 'mt-2 text-xs text-muted') => (
  !conciergeAction.active && isExternalApplicationJob(selectedJob) ? (
   <a
    href="#application-intent-disclosure"
    className={`${className} inline-block text-accent underline underline-offset-2 hover:text-accent-hover`}
    data-testid="application-intent-link"
   >
    {t('jobBoard.applicationIntentDetails')}
   </a>
  ) : null
 );
 const renderApplicationIntentDisclosure = () => (
  !conciergeAction.active && isExternalApplicationJob(selectedJob) ? (
   <section
    id="application-intent-disclosure"
    aria-labelledby="application-intent-disclosure-title"
    className="scroll-mt-24 mt-4 rounded-2xl border border-edge bg-surface-alt p-4 sm:p-5"
   >
    <h2 id="application-intent-disclosure-title" className="text-sm font-bold font-display text-heading">
     {t('jobBoard.applicationIntentDetails')}
    </h2>
    <p className="mt-2 text-xs leading-relaxed text-muted" data-testid="application-intent-consent">
     {t('jobBoard.applicationIntentConsent')}
    </p>
   </section>
  ) : null
 );
 const detailPageUrl = `${PUBLIC_SITE_URL}${buildJobPath(selectedJob)}`;
 const companySearchSlug = buildCompanySearchSlug(selectedJob.company, selectedJob.companyKey, locale);
 const detailJobCanton = resolveJobCanton(selectedJob);
 const companySearchHref = buildPath({ activeTab: 'job-board' as any, jobBoardCanton: detailJobCanton, jobSlug: companySearchSlug }, locale);
 // Job-specific FAQ (build-plugins/shared/jobPostingFaq.ts) — the same
 // deterministic template + canonical schema builder that services/seoService.ts
 // uses for the runtime FAQPage JSON-LD on client-side navigation, so the
 // visible accordion here never desyncs from the structured data (or from the
 // SSG-prerendered static page for this same job). isRemote detection uses the
 // predicate shared with jobsSeoPagesPlugin.ts and services/seoService.ts.
 const faqJobInput: JobInput = {
 id: selectedJob.id,
 slug: selectedJob.slug,
 title: selectedJobTitle,
 sourceTitle: selectedJob.title,
 description: detailDescription,
 company: selectedJob.company,
 companyKey: selectedJob.companyKey,
 companySlug: selectedJob.companySlug,
 companyDomain: selectedJob.companyDomain,
 addressLocality: selectedJob.addressLocality || selectedJob.location,
 addressRegion: detailJobCanton,
 addressCountry: selectedJob.addressCountry,
 postalCode: selectedJob.postalCode,
 streetAddress: selectedJob.streetAddress,
 streetAddressSource: selectedJob.streetAddressSource,
 companyRegisteredAddress: selectedJob.companyRegisteredAddress,
 companyKnownAddress: selectedJob.companyKnownAddress,
 postingDateSource: selectedJob.postingDateSource,
 datePosted: selectedJob.datePosted,
 validThrough: selectedJob.validThrough,
 validThroughSource: selectedJob.validThroughSource,
 postedDate: selectedJob.postedDate,
 firstSeenAt: selectedJob.firstSeenAt,
 lastSeenAt: selectedJob.lastSeenAt,
 lastObservedAt: selectedJob.lastObservedAt,
 crawledAt: selectedJob.crawledAt,
 scrapedAt: selectedJob.scrapedAt,
 updatedAt: selectedJob.updatedAt,
 employmentType: selectedJob.employmentType,
 contract: selectedJob.sourceContract,
 contractType: selectedJob.contractType,
 salarySource: selectedJob.salarySource,
 salaryMin: selectedJob.salaryMin ?? selectedJob.baseSalary?.value?.minValue ?? null,
 salaryMax: selectedJob.salaryMax ?? selectedJob.baseSalary?.value?.maxValue ?? null,
 salaryCurrency: selectedJob.currency || selectedJob.baseSalary?.currency || selectedJob.baseSalary?.value?.currency,
 sector: selectedJob.sector,
 category: selectedJob.category,
 url: selectedJob.url,
 applyUrl: selectedJob.applyUrl,
 };
 const faqIsRemote = isFullyRemoteListing({ title: selectedJob.title, location: selectedJob.location });
 const faqIsTicino = detailJobCanton === 'TI';
 const faqCantonDisplay = getCantonDisplayName(detailJobCanton, locale);
 const jobFaqPairs: JobFaqPair[] = jobDetailRuntime ? jobDetailRuntime.buildJobPostingFaqPairs(
 jobDetailRuntime.buildJobPostingFacts(faqJobInput, locale, { fallbackUrl: detailPageUrl }), {
 locale,
 jobUrl: selectedJobAction?.href || detailPageUrl,
 actionKind: selectedJobAction?.kind,
 cantonDisplay: faqCantonDisplay,
 isTicino: faqIsTicino,
 isRemote: faqIsRemote,
 }) : [];
 // City link is ALWAYS canton-semantic: /cerca-lavoro-<canton>/<città>/ for
 // EVERY canton (incl. TI) — never a foreign section (Zürich under
 // /cerca-lavoro-ticino/ is semantically wrong). Known municipality → canton
 // city hub; otherwise the canton board root. Content expansion for low-job
 // cantons/cities is governed downstream by the few-results rules.
 const detailCitySlug = !isMultiLocation(selectedJob.location)
 ? normalizeCitySlug(selectedJob.addressLocality || selectedJob.location || '')
 : '';
 const detailCityHub = !!(detailCitySlug && isKnownCityHub(detailCitySlug, detailJobCanton));
 const detailLocationHref = detailCityHub
 ? buildPath({ activeTab: 'job-board' as any, jobBoardCanton: detailJobCanton, jobSlug: detailCitySlug }, locale)
 : buildPath({ activeTab: 'job-board' as any, jobBoardCanton: detailJobCanton }, locale);
 const openCompanyFilter = (e: React.MouseEvent<HTMLAnchorElement>) => {
 e.preventDefault();
 e.stopPropagation();
 e.nativeEvent.stopImmediatePropagation?.();
 Analytics.trackSelectContent('job_board_company_filter_open', selectedJob.company);
 // Full navigation to the static company hub for the job's canton. The URL is
 // intentionally canton-scoped: `/aziende/<slug>/` is the Switzerland-wide
 // employer profile, while this page answers the narrower "company in this
 // canton" intent. The viewed job is active, so its company always has a
 // current-build canton hub (companySearchHref uses the same slug as the
 // emitter).
 window.location.assign(companySearchHref.split('?')[0]);
 };
 const parserCoverage = (() => {
 const assigned =
 canonicalSummary.length +
 timelineSections.reduce((sum, section) => sum + section.paragraphs.length + section.bullets.length, 0);
 const original = Math.max(1, detailParagraphs.length + requirementList.length);
 return Math.min(100, Math.round((assigned / original) * 100));
 })();
 const isSubheadBullet = (value: string) => /^(requisiti necessari|requisiti auspicati|required|preferred)$/i.test(String(value || '').trim());
 const locationSnapshot = jobPlaceRuntime?.getJobLocationSnapshot({
 location: selectedJob.location,
 addressLocality: selectedJob.addressLocality,
 postalCode: selectedJob.postalCode,
 }) ?? null;
 const isContactSection = (section: { id?: string; heading?: string }) => {
 const scope = `${String(section.id || '')} ${String(section.heading || '')}`.toLowerCase();
 return /contatt|contact|kontakt|coordina|referent/.test(scope);
 };

 const renderHybridSection = (
 section: { heading: string; paragraphs: string[]; bullets: string[] },
 keyPrefix: string
 ) => (
 <section className="hybrid-ab-section">
 <h4>{section.heading}</h4>
 {section.paragraphs.length > 0 && section.paragraphs.map((line, idx) => (
 <p key={`${keyPrefix}-p-${idx}`}>{line}</p>
 ))}
 {section.bullets.length > 0 && (
 <ul>
 {section.bullets.map((item, idx) => (
 <li key={`${keyPrefix}-b-${idx}`} className={isSubheadBullet(item) ? 'subhead' : undefined}>{item}</li>
 ))}
 </ul>
 )}
 </section>
 );

 if (hybridLayoutEnabled) {
 return (
 <div className="space-y-6 hybrid-ab-wrap">
 <style>{`
 .hybrid-ab-wrap { max-width: 1120px; }
 .hybrid-ab-root { border: 1px solid #d8e4f4; background: #fff; border-radius: 20px; padding: 12px; overflow: hidden; }
 .hybrid-ab-hero { border: 1px solid #cae0ff; background: linear-gradient(130deg, rgba(229, 243, 255, 0.98), rgba(237, 252, 245, 0.98)); border-radius: 16px; padding: 14px; margin-bottom: 10px; }
 .hybrid-ab-title { font-size: 23px; line-height: 1.18; letter-spacing: -0.01em; font-family:"Outfit", sans-serif; color: #0f172a; margin: 0; }
 .hybrid-ab-sub { margin-top: 4px; font-size: 14px; color: #475569; }
 .hybrid-ab-meta { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 7px; }
 .hybrid-ab-meta span { border: 1px solid #cfe0f7; background: rgba(255, 255, 255, 0.75); border-radius: 999px; padding: 5px 8px; font-size: 11px; font-weight: 800; color: #385171; }
 .hybrid-ab-meta span.coverage { font-size: 12px; color: #1d4f90; border-color: #b9d4fa; background: #ebf5ff; }
 .hybrid-ab-section { border: 1px solid #dce6f5; border-radius: 14px; padding: 12px; margin-bottom: 9px; background: #fff; }
 .hybrid-ab-section h4 { margin: 0 0 8px 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.02em; color: #2f435f; font-family:"Outfit", sans-serif; }
 .hybrid-ab-section p { margin: 0 0 8px 0; font-size: 14px; line-height: 1.58; color: #1f3149; }
 .hybrid-ab-section ul { margin: 0; padding-left: 18px; }
 .hybrid-ab-section li { margin-bottom: 7px; font-size: 14px; line-height: 1.52; color: #1f3149; }
 .hybrid-ab-section li.subhead { list-style: none; margin-left: -12px; margin-top: 4px; margin-bottom: 6px; font-weight: 800; color: #234b87; }
 .hybrid-ab-timeline { position: relative; margin-left: 6px; padding-left: 16px; border-left: 2px dashed #acc7ef; }
 .hybrid-ab-step { margin-bottom: 10px; position: relative; }
 .hybrid-ab-step::before { content:""; position: absolute; left: -22px; top: 8px; width: 9px; height: 9px; border-radius: 999px; background: #1769ff; }
 .hybrid-ab-cta { display: inline-flex; align-items: center; justify-content: center; margin-top: 2px; border-radius: 10px; text-decoration: none; background: linear-gradient(135deg, #1769ff, #0f8bff); color: #fff; font-size: 13px; font-weight: 800; padding: 10px 13px; border: none; cursor: pointer; }
 /* Dark mode overrides */
 .dark .hybrid-ab-root { border-color: #334155; background: #1e293b; }
 .dark .hybrid-ab-hero { border-color: #334155; background: linear-gradient(130deg, rgba(30, 41, 59, 0.98), rgba(20, 44, 52, 0.98)); }
 .dark .hybrid-ab-title { color: #f1f5f9; }
 .dark .hybrid-ab-sub { color: #94a3b8; }
 .dark .hybrid-ab-meta span { border-color: #475569; background: rgba(30, 41, 59, 0.75); color: #cbd5e1; }
 .dark .hybrid-ab-meta span.coverage { color: #93c5fd; border-color: #1e3a5f; background: #172554; }
 .dark .hybrid-ab-section { border-color: #334155; background: #1e293b; }
 .dark .hybrid-ab-section h4 { color: #cbd5e1; }
 .dark .hybrid-ab-section p { color: #e2e8f0; }
 .dark .hybrid-ab-section li { color: #e2e8f0; }
 .dark .hybrid-ab-section li.subhead { color: #93c5fd; }
 .dark .hybrid-ab-timeline { border-left-color: #475569; }
 .dark .hybrid-ab-step::before { background: #f59e0b; }
 .dark .hybrid-ab-cta { background: linear-gradient(135deg, #f59e0b, #d97706); }
 @media (max-width: 1120px) {
 .hybrid-ab-wrap { max-width: 100%; }
 }
 `}</style>
 <JobDetailBreadcrumbs locale={locale} job={selectedJob} title={selectedJobTitle} onSectionClick={backToList} />

 {conciergeAction.active && <div className="rounded-xl border border-accent-border bg-accent-subtle p-4 text-sm leading-6 text-body" role="status">
  <p>{t(conciergeAction.error || (conciergeAction.busy ? 'jobBoard.concierge.acceptingProposal' : 'jobBoard.concierge.proposalDetailContext'))}</p>
  {conciergeAction.serviceHref && <a href={conciergeAction.serviceHref} className="mt-1 inline-flex min-h-[44px] items-center font-semibold text-accent hover:underline">{t('jobBoard.concierge.backToService')}</a>}
 </div>}
 {authPendingNoticeJsx}

 {sumUpPaymentRecoveryBannerJsx}
 {exitQuestionRequested && <AssistedApplicationExitQuestion />}
 {assistedApplicationOfferJsx}
 {rewardedApplicationOfferJsx}

 <article className="hybrid-ab-root">
 <header className="hybrid-ab-hero">
 <h1 className="hybrid-ab-title">
 {selectedJobTitle}
 {selectedJob.featured && <Star className="inline-block w-4 h-4 ml-2 text-warning fill-warning" />}
 {selectedJob.featured && (
 <span className="ml-2 inline-flex items-center px-2 py-0.5 text-xs font-bold uppercase tracking-wide rounded-full bg-accent-subtle text-link align-middle">
 {t('jobBoard.sponsored')}
 </span>
 )}
 </h1>
 <p className="hybrid-ab-sub">{selectedJob.company} · {selectedJob.location} ({selectedJob.canton})</p>
 <div className="hybrid-ab-meta">
 <span>{`${JOB_META_LABELS[jobMetaLocale(locale)].category}: ${t(categoryTranslationKey(selectedJob))}`}</span>
 {contractTranslationKey(selectedJob) && <span>{`${JOB_META_LABELS[jobMetaLocale(locale)].contract}: ${t(contractTranslationKey(selectedJob)!)}`}</span>}
 <span>{`${JOB_META_LABELS[jobMetaLocale(locale)].salary}: ${salary || JOB_META_LABELS[jobMetaLocale(locale)].notSpecified}`}</span>
 <span className="coverage">{`Coverage parser: ${parserCoverage}%`}</span>
 </div>
 </header>

 {candidateProposalJobPanel}
 {renderHybridSection({
 heading: canonicalCopy.summary,
 paragraphs: canonicalSummary.length > 0 ? canonicalSummary : detailParagraphs.slice(0, 2),
 bullets: [],
 }, 'overview')}

 {(selectedJob.descriptionMd && locale === 'it') ? (
 // Sponsored publisher ads with a markdown description render the
 // publisher-authored sections directly (same renderer as the static
 // /lavoro/ page and the editor preview — escape-first, injection-safe).
 // IT-only: the markdown source is publisher-written Italian; other
 // locales keep their translated plain-text sections.
 <div
 className="hybrid-ab-section"
 dangerouslySetInnerHTML={{ __html: renderPublisherMarkdown(selectedJob.descriptionMd) }}
 />
 ) : (
 <div className="hybrid-ab-timeline">
 {timelineSections.map((section, index) => (
 <div key={`${section.id}-${index}`} className="hybrid-ab-step">
 {renderHybridSection(
 {
 heading: section.heading,
 paragraphs: section.paragraphs,
 bullets: section.bullets,
 },
 `${section.id}-${index}`
 )}
 </div>
 ))}
 </div>
 )}

 {!conciergeAction.active && isInHouseApply ? (
 <div id="candidatura">
 <PublisherApplyForm
 jobId={String((selectedJob as { publisherJobId?: string }).publisherJobId || '')}
 publisherUid={String((selectedJob as { publisherUid?: string }).publisherUid || '')}
 jobTitle={String(selectedJob.title || '')}
 jobSlug={String(selectedJob.slug || '')}
 />
 </div>
 ) : (
 <>
 <button
  type="button"
 className="hybrid-ab-cta"
 onPointerEnter={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onPointerDown={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onFocus={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onClick={() => handleApply(selectedJob)}
 >
 {selectedJobActionLabel}
 </button>
 {renderApplicationIntentConsent('mt-1.5 text-xs text-muted')}
 {!selectedJobActionIsNonApplication && rewardedCtaDisclosure && (
  <p className="mt-1.5 text-xs text-muted" data-testid="rewarded-cta-disclosure">{rewardedCtaDisclosure}</p>
 )}
 </>
 )}

 {!(selectedJob as unknown as { publisherJobId?: string }).publisherJobId && (
                  <a
                    href={buildPath({ activeTab: 'publish' }, locale) + '?claim=1'}
                    className="mt-3 inline-block text-xs font-medium text-muted hover:text-accent underline underline-offset-2"
                    onClick={() => {
                      const cj = selectedJob as unknown as Record<string, unknown>;
                      // Crawled listings carry no `employmentType` field — the value
                      // lives in `contract`. Derive the form's employmentType from it
                      // (same mapping the JobPosting structured data uses) so the claim
                      // pre-fill seeds it instead of leaving it at the FULL_TIME default.
                      const employmentType = CONTRACT_TO_EMPLOYMENT_TYPE[
                        normalizeJobContract(selectedJob.contract, selectedJob.title)
                      ];
                      // The publish form's salary inputs are CHF-only (submit hard-codes
                      // currency: 'CHF'). Only seed salary from CHF crawled listings — an
                      // EUR amount injected into a CHF field would be wrong, so leave it
                      // blank for EUR and let the employer fill it.
                      const salaryIsChf = selectedJob.currency !== 'EUR';
                      try {
                        sessionStorage.setItem('claimJobPrefill', JSON.stringify({
                          company: cj.company, title: cj.title, description: cj.description,
                          category: cj.category, sector: cj.sector, employmentType,
                          contractType: cj.contract, location: cj.location, canton: cj.canton,
                          applyUrl: selectedJobActionIsNonApplication ? undefined : cj.applyUrl || cj.url,
                          ...(salaryIsChf && cj.salaryMin != null ? { salaryMin: cj.salaryMin } : {}),
                          ...(salaryIsChf && cj.salaryMax != null ? { salaryMax: cj.salaryMax } : {}),
                        }));
                      } catch { /* storage blocked — publish page just won't prefill */ }
                      Analytics.trackSelectContent('job_board_claim_cta', `${selectedJob.company}_${selectedJob.title}`);
                    }}
                  >
                    {t('jobBoard.claimCta')}
                  </a>
                )}

                {salaryEstimateWidget && (
 <div className="mt-4">{salaryEstimateWidget}</div>
 )}
 {sectorContextWidget && (
 <div className="mt-3">{sectorContextWidget}</div>
 )}
 {renderApplicationIntentDisclosure()}
 </article>
 {detailAlertCtaJsx}
 {detailAlertButtonJsx}
 {jobDetailPromptJsx}
 {jobViewersActivityPromptJsx}
 {savedJobsNudgeJsx}
 </div>
 );
 }

 return (
 <div className="space-y-6">
 {/* Breadcrumb on its own row, as on the static page (its canton level goes
     back to the list); the desktop top leaderboard takes the full row below.
     Banner is lg+ only; on mobile only the trail shows. Auto Ads stay
     untouched — additional manual display unit. */}
 <JobDetailBreadcrumbs locale={locale} job={selectedJob} title={selectedJobTitle} onSectionClick={backToList}>
 {isDesktopLg && (
 <AdSenseBanner
 adSlot={AD_SLOTS.JOBDETAIL_TOP_BANNER.slot}
 adFormat={AD_SLOTS.JOBDETAIL_TOP_BANNER.format}
 fullWidthResponsive={AD_SLOTS.JOBDETAIL_TOP_BANNER.fullWidthResponsive}
 className="flex-1 min-w-0"
 />
 )}
 </JobDetailBreadcrumbs>

 {conciergeAction.active && <div className="rounded-xl border border-accent-border bg-accent-subtle p-4 text-sm leading-6 text-body" role="status">
  <p>{t(conciergeAction.error || (conciergeAction.busy ? 'jobBoard.concierge.acceptingProposal' : 'jobBoard.concierge.proposalDetailContext'))}</p>
  {conciergeAction.serviceHref && <a href={conciergeAction.serviceHref} className="mt-1 inline-flex min-h-[44px] items-center font-semibold text-accent hover:underline">{t('jobBoard.concierge.backToService')}</a>}
 </div>}
 {authPendingNoticeJsx}

 {sumUpPaymentRecoveryBannerJsx}
 {exitQuestionRequested && <AssistedApplicationExitQuestion />}
 {assistedApplicationOfferJsx}
 {rewardedApplicationOfferJsx}

 {/* 3-column rail grid: left rail | content | right rail. 180px rails at xl
     (1280–1399), widening to 300px at xlw (≥1400) to host the ArticleRailAd
     half-page creatives — same full-height side-rail layout as the article
     detail (BlogArticles) and expired-job views. Rail creatives only
     materialise at xlw; the narrow xl tier shows empty gutters. */}
 <div className={RAIL_GRID_CLASS_X} style={railStyle}>

 {/* ── Left Rail (desktop xl only) ── */}
 <aside className={RAIL_ASIDE_CLASS_X}>
 <Suspense fallback={null}><ArticleRailAdStack side="left" onEmptyResolved={onLeftEmptyResolved} /></Suspense>
 </aside>

 {/* ── Center content (existing 12-col job-detail grid) ── */}
 <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6">
 <article
  className="lg:col-span-8 lg:self-start space-y-4 sm:space-y-5"
  data-job-detail-content
 >
 <JobDetailHeaderCard data-no-auto-ads="inside">
 <div className={JOB_DETAIL_HEADER_CONTENT_CLASS}>
 <button
 type="button"
 onClick={() => handleApply(selectedJob, 'job_board_apply_header_logo')}
 aria-label={`${selectedJobActionLabel} ${selectedJob.company}`}
 className={`${JOB_DETAIL_HEADER_LOGO_FRAME_CLASS} transition-transform hover:scale-[1.02] focus:outline-none focus-visible:ring-2 focus-visible:ring-info`}
 >
 {logo ? (
 <img
 src={logo}
 alt={`Logo ${selectedJob.company}`}
 className={JOB_DETAIL_HEADER_LOGO_IMAGE_CLASS}
 width={56}
 height={56}
 decoding="async"
 onError={handleCompanyLogoError}
 />
 ) : (
 <Building2 className="w-9 h-9 text-muted" />
 )}
 </button>
 <div className={JOB_DETAIL_HEADER_COPY_CLASS}>
 <h1 className={JOB_DETAIL_HEADER_TITLE_CLASS}>
 <button
 type="button"
 onClick={() => handleApply(selectedJob, 'job_board_apply_header_title')}
 className="text-left hover:underline decoration-2 underline-offset-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-sm"
 >
 {selectedJobTitle}
 </button>
 {selectedJob.featured && <Star className="inline-block w-4 h-4 ml-2 text-warning fill-warning" />}
 </h1>
 <p className={JOB_DETAIL_HEADER_SUBTITLE_CLASS}>
 <a
 href={companySearchHref}
 onClickCapture={openCompanyFilter}
 className="hover:text-accent hover:underline underline-offset-2 transition-colors"
 >{selectedJob.company}</a>
 {' · '}
 {detailLocationHref ? (
 <a
 href={detailLocationHref}
 onClick={(e) => {
 e.preventDefault();
 applySearchQuery('');
 // Soft-nav via onJobRouteChange keeps staticOverlay false so the canton
 // city hub / canton list renders in React without a blank-page flash.
 onJobRouteChange?.(detailCityHub ? detailCitySlug : '', detailJobCanton);
 window.scrollTo({ top: 0, behavior: 'smooth' });
 Analytics.trackSelectContent('job_board_location_filter_open', selectedJob.location);
 }}
 className="inline-flex min-h-[44px] items-center py-1 hover:text-accent hover:underline underline-offset-2 transition-colors"
 >{selectedJob.location} ({selectedJob.canton})</a>
 ) : (
 <>{selectedJob.location} ({selectedJob.canton})</>
 )}
 </p>
 </div>
 {/* Save toggle (#4466). Moved out of the badge row and into the header
     corner, on the title's own row: in the chip strip it read as a seventh
     metadata pill among six non-interactive ones (category, contract,
     freshness, salary…), which is the worst place to put the only control
     in that strip. Still in flow and still rendered from first paint, so
     the zero-CLS property the chip was built for is unchanged — it is the
     same node in a different flex parent, not a `fixed`/`absolute` overlay
     that would have to be reserved for.
     Icon-only below `sm`, because `shrink-0` + a visible label claimed
     ~110px of a ~313px row at 390px and left the h1 a ~148px column: a
     single long word (`Collaborateur*trice`, ~240px at 24px) then
     overflowed `min-w-0 flex-1` and painted OVER this button. The label
     survives for assistive tech in `aria-label`, which is why it is set
     here and not left to the text node. */}
 <button
 type="button"
 onClick={() => handleToggleSave(selectedJob, 'detail')}
 aria-pressed={savedJobIds.has(selectedJob.id)}
 aria-label={savedJobIds.has(selectedJob.id) ? t('jobBoard.save.saved') : t('jobBoard.save.cta')}
 className={`shrink-0 justify-center min-w-[44px] px-2.5 sm:px-3 py-2 min-h-[44px] rounded-full inline-flex items-center gap-1.5 text-xs font-semibold border transition-colors ${
 savedJobIds.has(selectedJob.id)
 ? 'bg-accent-subtle text-accent border-accent-border'
 : 'bg-surface/90 text-subtle border-edge hover:text-accent hover:border-accent-border'
 }`}
 >
 <Bookmark className={`w-3.5 h-3.5 ${savedJobIds.has(selectedJob.id) ? 'fill-current' : ''}`} aria-hidden="true" />
 <span className="hidden sm:inline">{savedJobIds.has(selectedJob.id) ? t('jobBoard.save.saved') : t('jobBoard.save.cta')}</span>
 </button>
 </div>

 {/* Meta pills (category, contract, freshness, "new", salary) — moved up
     from the header's LAST child to the title's own block. They used to sit
     below EmployerHubCta + the follow CTA + its consent notice, so at 390px
     the salary — the one metadatum a reader scans for — landed roughly two
     blocks below the fold, while the gated header (`!hasAccess`) has always
     carried the same six values directly under the h1. Same values, same
     order, one position; the two branches now agree. */}
 <JobDetailMetadataRow reserveRows={2}>
 <JobDetailMetaPill tone="neutral">
 {t(categoryTranslationKey(selectedJob))}
 </JobDetailMetaPill>
 {contractTranslationKey(selectedJob) && <JobDetailMetaPill tone="accent">
 {t(contractTranslationKey(selectedJob)!)}
 </JobDetailMetaPill>}
 <JobDetailMetaPill tone="success">
 {daysSincePosted(selectedJob.displayPostingDate)}
 </JobDetailMetaPill>
 {isNewJob(selectedJob) && (
 <JobDetailMetaPill tone="success" icon={
 <Sparkles className="w-3 h-3" />
 }>
 {t('jobBoard.badge.new')}
 </JobDetailMetaPill>
 )}
 {salary && (
 <JobDetailMetaPill tone="success" icon={<Banknote className="w-3 h-3" />}>
 {salary}
 </JobDetailMetaPill>
 )}
 </JobDetailMetadataRow>
 <JobListingHints job={selectedJob} locale={locale as Locale} />

 {/* The employer's evergreen hub. `jobsSeoPagesPlugin` already emits this
     link into the STATIC job page, so a crawler saw it and the reader lost
     it the moment React hydrated over the shell — this is the hydrated
     half of the same link, and it is the surface where reader intent is
     highest (the expired and orphan views have carried it for longer). */}
 <EmployerHubCta company={selectedJob.company} companyKey={selectedJob.companyKey} locale={locale as Locale} proof={seededEmployerHub} />

 {/* CompanyAlert (#5012): "Segui questa azienda", now in the employer block
     of the header instead of ~200 lines down the page, under the apply/share
     row. Two reasons it moved rather than being duplicated up here:
       · it is the same subscription the hub link's employer is about, so the
         two controls answer one question — "this company" — and reading them
         together is what makes the second one obvious;
       · CompanyFollowButton holds its follow/unfollow state locally and
         resolves it through the shared alerts cache. A second instance
         on the same page would not just re-query: after one click the two
         would disagree, and clicking the stale one writes a SECOND alert
         document for the same employer, burning one of the visitor's few
         alert slots.
         One control, moved. */}
 {companyFollowCta(selectedJob, 'company_follow_button')}
 </JobDetailHeaderCard>

 {candidateProposalJobPanel}
 {isCrawlerVisitor ? (
 <div data-testid="job-crawler-description" dangerouslySetInnerHTML={{ __html: renderJobDescriptionContent(descriptionCandidate || '', locale, Array.isArray(requirements) ? requirements : []) }} />
 ) : <>
 <section className="section rounded-2xl border border-edge bg-surface p-4 sm:p-5 space-y-3">
 <h2 className="text-base font-bold text-heading">{canonicalCopy.summary}</h2>
 {enrichmentLoading && canonicalSummary.length === 0 && !detailDescription ? (
 <div className="space-y-2">
 <div className="animate-pulse bg-surface-raised rounded h-4 w-full" />
 <div className="animate-pulse bg-surface-raised rounded h-4 w-full" />
 <div className="animate-pulse bg-surface-raised rounded h-4 w-11/12" />
 <div className="animate-pulse bg-surface-raised rounded h-4 w-4/5" />
 </div>
 ) : canonicalContent.summary.length > 0 ? (
 <div className="space-y-2">
 {canonicalContent.summary.map((line, i) => (
 <p key={i} className="text-sm leading-relaxed text-body">{line}</p>
 ))}
 </div>
 ) : (
 <div className="space-y-2">
 {renderFormattedDescription(detailDescription)}
 </div>
 )}
 {canonicalHighlights.length > 0 && (
 <div className="pt-1">
 <h3 className="text-xs font-semibold uppercase tracking-wide text-muted mb-2">{canonicalCopy.highlights}</h3>
 <div className="flex flex-wrap gap-2">
 {canonicalHighlights.map((item, i) => (
 <span
 key={i}
 className="text-xs px-2.5 py-1 rounded-full bg-info-subtle text-info border border-info-border"
 >
 {item}
 </span>
 ))}
 </div>
 </div>
 )}
 </section>

 {enrichmentLoading && timelineSections.length === 0 && !detailDescription ? (
 <>
 <section className="section rounded-2xl border border-edge bg-surface p-4 sm:p-5 space-y-2">
 <h2 className="text-base font-bold text-heading">{canonicalCopy.details}</h2>
 <div className="space-y-2">
 <div className="animate-pulse bg-surface-raised rounded h-4 w-full" />
 <div className="animate-pulse bg-surface-raised rounded h-4 w-full" />
 <div className="animate-pulse bg-surface-raised rounded h-4 w-5/6" />
 </div>
 </section>
 <section className="section rounded-2xl border border-edge bg-surface p-4 sm:p-5 space-y-2">
 <div className="animate-pulse bg-surface-raised rounded h-5 w-40" />
 <div className="space-y-1.5 pl-4">
 <div className="animate-pulse bg-surface-raised rounded h-4 w-3/4" />
 <div className="animate-pulse bg-surface-raised rounded h-4 w-2/3" />
 <div className="animate-pulse bg-surface-raised rounded h-4 w-4/5" />
 </div>
 </section>
 </>
 ) : timelineSections.length > 0 ? (
 <div className="timeline relative pl-6 space-y-3">
 <div className="absolute left-[9px] top-1 bottom-1 border-l-2 border-dashed border-accent-border" />
 {timelineSections.map((section, index) => (
 <div key={`${section.id}-${index}`} className="timeline-step relative">
 <span className="absolute -left-[23px] top-2 w-3 h-3 rounded-full bg-accent ring-2 ring-surface" />
 <section className="section rounded-2xl border border-edge bg-surface p-4 sm:p-5 space-y-2">
 <h2 className="text-base font-semibold text-heading mb-1">
 {section.heading}
 </h2>
 {section.paragraphs.length > 0 && section.paragraphs.map((line, i) => (
 <p key={i} className="text-sm leading-relaxed text-body">
 {isContactSection(section) ? renderContactRichText(line, selectedJob, locale, detailPageUrl) : line}
 </p>
 ))}
 {section.bullets.length > 0 && (
 <ul className="space-y-1.5 pl-4 list-disc marker:text-accent">
 {section.bullets.map((item, i) => (
 <li
 key={i}
 className={[
 'text-sm leading-relaxed text-body',
 isSubheadBullet(item) ? 'list-none -ml-3 font-bold text-accent' : '',
 ].join(' ').trim()}
 >
 {isContactSection(section) ? renderContactRichText(item, selectedJob, locale, detailPageUrl) : item}
 </li>
 ))}
 </ul>
 )}
 </section>
 </div>
 ))}
 </div>
 ) : (
 <section className="section rounded-2xl border border-edge bg-surface p-4 sm:p-5 space-y-2">
 <h2 className="text-base font-bold text-heading">{canonicalCopy.details}</h2>
 <div className="space-y-2">
 {renderFormattedDescription(detailDescription)}
 </div>
 </section>
 )}

 </>}

 {!isCrawlerVisitor && (
  <div className="space-y-2">
   <JobCvFitMatcher
    key={authUser?.uid || 'anonymous'}
    requirements={Array.isArray(canonicalRequirements) ? canonicalRequirements : []}
    userId={authUser?.uid}
    locale={locale}
    onRequireAuth={onRequireAuth}
    onDownloadBilingualCv={bilingualCvStatus === 'ready' || bilingualCvStatus === 'failed' ? downloadBilingualCv : undefined}
   />
   {bilingualCvStatus !== 'ready' && (
    <p role="status" className="text-xs text-muted">
     {bilingualCvStatus === 'signed_out'
      ? t('jobBoard.cvDownload.signIn')
      : bilingualCvStatus === 'checking'
       ? t('jobBoard.cvDownload.checking')
       : bilingualCvStatus === 'downloading'
        ? t('jobBoard.cvDownload.downloading')
        : bilingualCvStatus === 'failed'
         ? t('jobBoard.cvDownload.failed')
         : t('jobBoard.cvDownload.unavailable')}
    </p>
   )}
  </div>
 )}

 {/* S6 — Mobile-only action block below the description. CTA + money-signal
  *   after the prose so meaty job description leads above the fold per CLAUDE.md #15.
  *   Desktop keeps the sticky right rail so this block is hidden on lg+. */}
 <section
 aria-label={t('jobBoard.snapshotTitle')}
 className="lg:hidden rounded-2xl border border-edge bg-surface p-4 space-y-3"
 >
 <button
 onPointerEnter={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onPointerDown={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onFocus={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onClick={() => handleApply(selectedJob)}
 className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 min-h-[48px] text-base font-semibold font-display bg-accent hover:bg-accent-hover text-on-accent rounded-lg transition-colors"
 >
 <ArrowUpRight className="w-4 h-4" />
 {selectedJobActionLabel}
 </button>
 <JobDetailLinkedInPeopleButton
 companyName={selectedJob.company}
 className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] text-sm font-semibold font-display border border-edge text-body rounded-lg hover:bg-surface-raised transition-colors"
 />
 {renderApplicationIntentConsent()}
 {appliedNoticeJsx}
 <dl className="grid grid-cols-3 gap-2 text-xs">
 <div className="rounded-lg bg-surface-alt p-2 text-center">
 <dt className="uppercase tracking-wide text-[10px] text-muted">{t('jobBoard.snapshot.location')}</dt>
 <dd className="font-semibold font-display text-strong mt-0.5 leading-tight truncate">
 {locationSnapshot?.locality || selectedJob.location}
 </dd>
 </div>
 {contractTranslationKey(selectedJob) && <div className="rounded-lg bg-surface-alt p-2 text-center">
 <dt className="uppercase tracking-wide text-[10px] text-muted">{t('jobBoard.snapshot.contract')}</dt>
 <dd className="font-semibold font-display text-strong mt-0.5 leading-tight">
 {t(contractTranslationKey(selectedJob)!)}
 </dd>
 </div>}
 <div className="rounded-lg bg-surface-alt p-2 text-center">
 <dt className="uppercase tracking-wide text-[10px] text-muted">{t('jobBoard.snapshot.published')}</dt>
 <dd className="font-semibold font-display text-strong mt-0.5 leading-tight">
 {daysSincePosted(selectedJob.displayPostingDate)}
 </dd>
 </div>
 </dl>
 {salaryEstimateWidget}
 </section>

 {/* In-house / forward-email publisher ads: candidate applies via this
  *   on-page form (writes the `applications` doc → CF emails the publisher).
  *   The /lavoro/<slug>/candidatura/ deep-link (router + useEffect ~2668)
  *   and every apply CTA scroll here. Anchor offset clears the sticky nav. */}
 {!conciergeAction.active && isInHouseApply && (
 <div id="candidatura" className="scroll-mt-24">
 <PublisherApplyForm
 jobId={String((selectedJob as { publisherJobId?: string }).publisherJobId || '')}
 publisherUid={String((selectedJob as { publisherUid?: string }).publisherUid || '')}
 jobTitle={String(selectedJob.title || '')}
 jobSlug={String(selectedJob.slug || '')}
 />
 </div>
 )}

 {similarTopJsx}

 {/* In-article ad — mobile/tablet only (desktop has sidebar ad) */}
 {!isDesktopLg && (
 <AdSenseBanner
 adSlot={AD_SLOTS.ARTICLE_INLINE_MOBILE.slot}
 adFormat={AD_SLOTS.ARTICLE_INLINE_MOBILE.format}
 adLayout={AD_SLOTS.ARTICLE_INLINE_MOBILE.layout}
 fullWidthResponsive={false}
 className="my-4"
 />
 )}

 <CompanyDossierCard
 data={{
 companyName: selectedJob.company,
 ceo: (selectedJob as any).companyCeo || (selectedJob as any).ceo || null,
 employees: (selectedJob as any).companyEmployees || (selectedJob as any).employees || null,
 website: (selectedJob as any).companyWebsite || (selectedJob as any).website || null,
 linkedinUrl: (selectedJob as any).companyLinkedin || null,
 wikipediaSummary: (selectedJob as any).companySummary || (selectedJob as any).wikipediaSummary || null,
 }}
 />

 <a
 href={companySearchHref}
 onClickCapture={openCompanyFilter}
 className="block rounded-xl border border-edge bg-surface-alt/50 p-4 hover:border-accent-border hover:bg-surface-raised/70 transition-colors"
 >
 <div className="flex items-start gap-3">
 <div className="w-10 h-10 rounded-lg bg-surface border border-edge flex items-center justify-center overflow-hidden shrink-0">
 {logo ? (
 <img
 src={logo}
 alt={`Logo ${selectedJob.company}`}
 className="w-7 h-7 object-contain"
 width={28}
 height={28}
 loading="lazy"
 onError={handleCompanyLogoError} /> ) : ( <Building2 className="w-4 h-4 text-muted" /> )} </div> <div className="min-w-0"> <h3 className="text-sm font-bold font-display text-heading">{t('jobBoard.companyHeading')}</h3> <p className="text-sm text-subtle mt-1"> {selectedJob.company} · {selectedJob.location} ({selectedJob.canton}) </p> <p className="text-sm text-muted mt-2"> {/* BLOCK-B: Regionalize for national expansion — currently hardcodes Ticino/Tessin text */} {COMPANY_MONITORING_COPY[locale]} </p> </div> </div> </a> <div className="flex flex-wrap gap-3 pt-1">
 <button onPointerEnter={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onPointerDown={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onFocus={selectedJobActionIsNonApplication ? undefined : warmAssistedCheckout} onClick={() => handleApply(selectedJob)} className="inline-flex items-center gap-2 px-4 py-2 min-h-[44px] text-sm font-semibold font-display bg-accent hover:bg-accent-hover text-on-accent rounded-lg transition-colors" >
 <ArrowUpRight className="w-4 h-4" />
 {selectedJobActionLabel}
 </button>
 <button type="button" onClick={() => void handleShare(selectedJob)} className="inline-flex items-center gap-2 px-4 py-2 min-h-[44px] text-sm font-semibold font-display border border-edge text-body text-strong rounded-lg hover:bg-surface-raised" >
 <ArrowUpRight className="w-4 h-4" />
 {t('common.share')}
 </button>
 <JobDetailLinkedInPeopleButton companyName={selectedJob.company} />
 </div>
 {/* Show the source-observed ATS fields directly below the application actions. */}
 <JobPreApplyChecklist
 companyName={selectedJob.company}
 atsApplicationForm={selectedJob.atsApplicationForm}
 locale={locale}
 t={t}
 />
 {!selectedJobActionIsNonApplication && rewardedCtaDisclosure && ( <p className="mt-2 text-xs text-muted" data-testid="rewarded-cta-disclosure">{rewardedCtaDisclosure}</p> )} {appliedNoticeJsx}
 {!similarTopShown && detailAlertCtaJsx}
 {renderApplicationIntentConsent()}
 {!similarTopShown && detailAlertButtonJsx}

 {/* Job-specific FAQ accordion — visible counterpart of the FAQPage JSON-LD
 injected by services/seoService.ts (content-parity rule, CLAUDE.md §
 Static SEO Pages). Collapsed by default: prose FAQ sits below the
 action/data area per the mobile-first content-order rule. */}
 {renderApplicationIntentDisclosure()}
 {jobFaqPairs.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-4 sm:p-5 space-y-3">
 <h2 className="text-base font-bold font-display text-heading">{t('jobBoard.faq.title')}</h2>
 <div className="space-y-3">
 {jobFaqPairs.map((entry) => (
 <details key={entry.q} className="rounded-2xl border border-edge px-4 py-3">
 <summary className="cursor-pointer text-sm font-bold text-heading">{entry.q}</summary>
 <p className="mt-3 text-sm leading-7 text-subtle">{entry.a}</p>
 </details>
 ))}
 </div>
 </section>
 )}
 </article> <aside className="hidden lg:block lg:col-span-4"> {/* Painted once postal code and crossings are in (bounded wait): cards that are not visible yet cannot jump. */} <div className={`sticky top-20 space-y-4${jobDetailRuntimePending ? ' invisible' : ''}`}> <Callout status="accent" icon={<Briefcase size={15} />} className="rounded-xl"> <div className="text-sm font-bold font-display text-heading"> {t('jobBoard.snapshotTitle')} </div> <div className="mt-3 space-y-2 text-xs text-subtle"> <div className="flex items-center justify-between gap-2"> <span>{t('jobBoard.snapshot.location')}</span> <div className="text-right"> <div className="font-semibold font-display text-strong"> {locationSnapshot?.locality || selectedJob.location} </div> {locationSnapshot?.postalCode && ( <div className="text-[11px] text-muted leading-tight mt-0.5"> {t('jobBoard.snapshot.postalCode')}: {locationSnapshot.postalCode} </div> )} </div> </div> {contractTranslationKey(selectedJob) && <div className="flex items-center justify-between gap-2"> <span>{t('jobBoard.snapshot.contract')}</span> <span className="font-semibold font-display text-strong"> {t(contractTranslationKey(selectedJob)!)} </span> </div>} <div className="flex items-center justify-between gap-2"> <span>{t('jobBoard.snapshot.published')}</span> <span className="font-semibold font-display text-strong">{daysSincePosted(selectedJob.displayPostingDate)}</span> </div> {locationSnapshot?.crossings && locationSnapshot.crossings.length > 0 && ( <div className="pt-2 border-t border-edge/60"> <div className="mb-1.5 text-xs font-semibold font-display uppercase tracking-wide text-muted"> {t('jobBoard.snapshot.borderCrossings')} </div> <div className="space-y-1"> {locationSnapshot.crossings.map((crossing) => ( <a key={crossing.id} href={buildPath({ activeTab: 'guida', guidaSubTab: 'border', borderCrossing: crossing.id, }, locale)} className="flex items-center justify-between gap-2 rounded-lg px-2 py-2.5 min-h-[44px] lg:min-h-0 lg:py-1.5 bg-surface-alt hover:bg-surface-raised/50 text-body transition-colors" > <span className="font-medium font-display leading-tight">{crossing.name}</span> <ArrowUpRight className="w-3 h-3 text-muted" /> </a> ))} </div> </div> )} </div> </Callout> {canonicalContent.process.length > 0 && timelineSections.length === 0 && ( <Callout status="info" icon={<Calendar size={15} />} className="rounded-xl"> <div className="text-sm font-bold font-display text-heading"> {canonicalCopy.process} </div> <ul className="mt-2 space-y-1.5 pl-4 list-disc marker:text-info "> {canonicalContent.process.map((item, i) => ( <li key={i} className="text-sm leading-relaxed text-subtle">{item}</li> ))} </ul> </Callout> )} <Callout status="success" icon={<Users size={15} />} className="rounded-xl"> <div className="text-sm font-bold font-display text-heading"> {t('jobBoard.adviceTitle')} </div> <p className="mt-2 text-sm leading-relaxed text-subtle"> {t('jobBoard.adviceDescription')} </p> <button onPointerEnter={warmAssistedCheckout} onPointerDown={warmAssistedCheckout} onFocus={warmAssistedCheckout} onClick={() => handleApply(selectedJob)} className="mt-3 w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 min-h-[44px] text-sm font-semibold font-display bg-success-strong hover:bg-success-strong-hover text-on-accent rounded-lg" > {t(conciergeAction.active ? conciergeAction.labelKey : 'jobBoard.adviceCta')} </button> </Callout> {relatedSearches.length > 0 && ( <Callout status="accent" icon={<Search size={15} />} className="rounded-xl"> <div className="text-sm font-bold font-display text-heading"> {canonicalCopy.keywords} </div> <div className="mt-2 flex flex-wrap gap-2"> {relatedSearches.map((keyword, i) => { const searchHref = buildPath({ activeTab: 'job-board' as any, jobBoardCanton: JOB_BOARD_CANTON_AGGREGATE, jobSlug: buildSearchSlug(keyword, locale) }, locale); return ( <a key={i} href={searchHref} onClick={(e) => { e.preventDefault(); navigateToRelatedSearch(keyword); }} className="text-xs px-2.5 py-1.5 min-h-[44px] inline-flex items-center rounded-full bg-accent-subtle text-accent border border-accent-border" > {keyword} </a> ); })} </div> </Callout> )} {salaryEstimateWidget} {sectorContextWidget} <Suspense fallback={null}><PartnerRecommendations context="jobs" maxCards={1} /></Suspense> {isDesktopLg && ( <AdSenseBanner adSlot={AD_SLOTS.JOBDETAIL_SIDEBAR.slot} adFormat={AD_SLOTS.JOBDETAIL_SIDEBAR.format} fullWidthResponsive className="mt-2" /> )}<Callout status="accent" icon={<Mail size={15} />} className="rounded-xl"> <div className="text-sm font-bold font-display text-heading"> {t('jobBoard.publishTitle')} </div> <p className="mt-2 text-sm leading-relaxed text-subtle"> {t('jobBoard.publishDescription', cantonI18n)} </p> <button onClick={onPostJob} className="mt-3 w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 min-h-[44px] text-sm font-semibold font-display border border-accent-border text-accent rounded-lg hover:bg-accent-subtle" > {t('jobBoard.publishCta')} </button> </Callout> </div> </aside> </div> {/* ── Right Rail (desktop xl only) ── */} <aside className={RAIL_ASIDE_CLASS_X}> <Suspense fallback={null}><ArticleRailAdStack side="right" onEmptyResolved={onRightEmptyResolved} /></Suspense> </aside> </div> {/* AdSense — job detail end multiplex */} <AdSenseBanner adSlot={AD_SLOTS.JOBDETAIL_END_MULTIPLEX.slot} adFormat={AD_SLOTS.JOBDETAIL_END_MULTIPLEX.format} className="mt-6 mb-4" /> {relatedJobs.length > 0 && ( <section className="rounded-2xl border border-edge bg-surface p-5"> <h2 className="text-lg font-bold font-display text-heading mb-4">{t('jobBoard.relatedTitle')}</h2> <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3"> {relatedJobs.flatMap((job, relIdx) => { const jobLogo = companyLogoUrl(job); const card = ( <div key={buildListingDedupKey(job)} className="relative"> <a ref={jobLinkRef} href={buildJobPath(job)} onClick={(e) => { if (selectedJob) { Analytics.trackJobMatchSimilarClick(selectedJob.slug || '', job.slug || '', describeSimilarJobMatchReason(selectedJob, job), relIdx); } openDetail(job, false, e); }} className="flex flex-col justify-center w-full h-full text-left rounded-xl border border-edge p-3 pr-12 hover:border-accent-border hover:bg-surface-raised/40 transition-colors" > <div className="flex items-start gap-3"> <div className="w-12 h-12 rounded-lg bg-surface-raised flex items-center justify-center overflow-hidden border border-edge shrink-0"> {jobLogo ? ( <img src={jobLogo} alt={`Logo ${job.company}`} className="w-8 h-8 object-contain" width={32} height={32} loading="lazy" onError={handleCompanyLogoError} />
 ) : (
 <Building2 className="w-5 h-5 text-muted" />
 )}
 </div>
 <div className="min-w-0">
 <div className="text-sm font-bold text-heading line-clamp-2">
 {sanitizeJobTitle(localizedJobDisplayTitle(job, locale))}
 </div>
 <div className="text-sm text-subtle mt-0.5">
 {job.company} · {isMultiLocation(job.location) ? t('jobBoard.location.multiLocation') : job.location}
 </div>
 </div>
 </div>
 </a> <JobSaveButton job={toSaveableJob(job)} surface="card_similar" /> </div>
 );
 const nodes: React.ReactNode[] = [card];
 // One in-feed ad after every Nth related card (shared `shouldPlaceInfeedAd`
 // cadence, same as the main list); `col-span-full` so it spans the grid row.
 if (relIdx + 1 < relatedJobs.length && shouldPlaceInfeedAd(relIdx + 1)) {
 nodes.push(
 <div key={`rel-infeed-${job.id}`} className="col-span-full">
 {renderInfeedAd(`related-${relIdx}`)}
 </div>
 );
 }
 return nodes;
 })}
 </div>
 </section>
 )}

 <StaticOfferLinks hasRelatedOffers={relatedJobs.length > 0} />

 {/* AdSense — between related jobs and articles */}
 {AD_SLOTS.JOBDETAIL_BETWEEN_SECTIONS && (
 <AdSenseBanner
 adSlot={AD_SLOTS.JOBDETAIL_BETWEEN_SECTIONS.slot}
 adFormat={AD_SLOTS.JOBDETAIL_BETWEEN_SECTIONS.format}
 className="my-4"
 />
 )}

 <div ref={relatedArticleMetadataRef} aria-hidden="true" className="h-0" />
 {relatedArticles.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <div className="flex items-center justify-between mb-4">
 <h2 className="text-lg font-bold font-display text-heading flex items-center gap-2">
 <BookOpen className="w-5 h-5 text-success" />
 {t('jobBoard.relatedArticlesTitle')}
 </h2>
 <a
 href={buildPath({ activeTab: 'blog' })}
 onClick={(e) => { e.preventDefault(); nav.navigateTo('blog'); }}
 className="text-xs font-semibold text-success hover:underline"
 >
 {t('blog.relatedArticles')}
 </a>
 </div>
 <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
 {relatedArticles.map((article) => (
 <a
 key={article.id}
 href={buildPath({ activeTab: 'blog', blogArticle: article.id as BlogArticleId })}
 onClick={(e) => { e.preventDefault(); nav.navigateTo('blog', article.id as BlogArticleId); }}
 className="text-left rounded-xl border border-success-border p-3 bg-success-subtle/60 hover:bg-success-subtle transition-colors"
 >
 <div className="flex items-start gap-3">
 <div className="w-12 h-12 rounded-lg overflow-hidden shrink-0">
 <img
 src={article.image}
 alt={t(`blog.article.${article.id}.title`)}
 width={48}
 height={48}
 className="w-12 h-12 object-cover"
 loading="lazy"
 />
 </div>
 <div className="min-w-0">
 <div className="text-sm font-bold text-heading line-clamp-2">
 {t(`blog.article.${article.id}.title`)}
 </div>
 <div className="text-sm text-subtle mt-0.5">
 {t(`blog.article.${article.id}.excerpt`).slice(0, 80)}…
 </div>
 </div>
 </div>
 </a>
 ))}
 </div>
 </section>
 )}

 {/* Internal link to job listing — SEO anchor for head-term"lavoro ticino" */}
 <nav className="text-center py-4">
 <a
 href={jobBoardListPath}
 onClick={(e) => { e.preventDefault(); backToList(); }}
 className="inline-flex items-center gap-2 min-h-[44px] text-sm font-semibold text-accent hover:underline"
 >
 <Briefcase className="w-4 h-4" />
 {t('jobBoard.allJobsCta', cantonI18n)}
 </a>
 </nav>
 {jobDetailPromptJsx}
 {jobViewersActivityPromptJsx}
 {savedJobsNudgeJsx}
 </div>
 );
 }

 const handleBoardFilterAlertAuthRequired = (handoff: JobBoardFilterAlertHandoff) => {
  const keyword = handoff.config.keywords.join(', ');
  setJobBoardAlertAuthHandoff(handoff);
  Analytics.trackJobAlertAuthHandoff(
   'job_board_filters',
   'pending_saved',
   keyword,
  );
  requestSlot('job-board-alert-auth-prompt', POPUP_PRIORITY.AUTH_GATE);
  setJobBoardAlertAuthPromptOpen(true);
 };

 const handleBoardFilterAlertAuthPromptDismiss = () => {
  const keyword = jobBoardAlertAuthHandoff?.config.keywords.join(', ') || boardFilterAlertKeywordLabel;
  Analytics.trackJobAlertAuthHandoff(
   'job_board_filters',
   'dismissed',
   keyword,
  );
  releaseSlot('job-board-alert-auth-prompt');
  setJobBoardAlertAuthPromptOpen(false);
  setJobBoardAlertAuthHandoff(null);
 };

 // This surface stays next to the filters so a category/sector intent is
 // actionable before the first result on mobile. Anonymous visitors keep the
 // exact filter intent parked while the contextual auth gate is shown;
 // authenticated visitors keep the one-tap create path below.
 const boardFilterAlertAuthPromptJsx = jobBoardAlertAuthPromptOpen && jobBoardAlertAuthHandoff ? (
 <Suspense fallback={null}>
 <JobAlertAuthPromptModal
 locale={locale}
 handoff={jobBoardAlertAuthHandoff}
 onDismiss={handleBoardFilterAlertAuthPromptDismiss}
 />
 </Suspense>
 ) : null;

 const boardFilterAlertCtaJsx = boardFilterAlertVisible ? (
 <Suspense fallback={null}>
 <JobBoardFilterAlertCta
 userId={userId}
 email={userEmail}
 locale={locale}
 context={boardFilterAlertContext}
 onImpression={() => trackJobAlertCtaShownOnce('job_board_filters', boardFilterAlertKeywordLabel)}
 keywordLabel={boardFilterAlertKeywordLabel}
 cantonCode={boardFilterAlertCantonCode}
 filters={{
 locations: boardFilterAlertLocations,
 contractTypes: selectedContract === 'all' ? [] : [selectedContract],
 sectors: selectedSector === 'all' ? [] : [selectedSector],
 }}
 formOrigin="job_board_filters"
 onAnonymousAuthRequired={handleBoardFilterAlertAuthRequired}
 onAccepted={() => Analytics.trackJobAlertCtaClick('job_board_filters', 'accept', boardFilterAlertKeywordLabel)}
 onAnonymousOpen={(handoff) => {
 Analytics.trackJobAlertCtaClick('job_board_filters', 'open', handoff.config.keywords.join(', '));
 }}
 onSubscribed={() => {
 Analytics.trackJobAlertCtaClick('job_board_filters', 'success', boardFilterAlertKeywordLabel);
 Analytics.trackJobAlertCreated({
 keywords: boardFilterAlertKeywordLabel,
 location: boardFilterAlertCantonCode || '',
 frequency: 'weekly',
 surface: 'job_board_filters',
 });
 invalidateUserAlertsCache();
 if (boardFilterAlertHideTimerRef.current !== null) window.clearTimeout(boardFilterAlertHideTimerRef.current);
 boardFilterAlertHideTimerRef.current = window.setTimeout(() => {
 boardFilterAlertHideTimerRef.current = null;
 setBoardFilterAlertEligible(false);
 }, 2500);
 }}
 onErrored={() => {
 Analytics.trackJobAlertCtaClick('job_board_filters', 'error', boardFilterAlertKeywordLabel);
 }}
 />
 </Suspense>
 ) : null;

 const postFirstResultsUtilities = (
 <div className="space-y-3" data-testid="jobboard-post-first-results-utilities">
 {/* Role/category shortcuts are useful after users have seen real inventory,
     but no longer push the first result below the mobile fold. */}
 <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide" role="group" aria-label={t('jobBoard.quickFilters.label')}>
 <JobBoardQuickFilterChips chips={[
 { id: 'nurse', group: 'search', icon: Briefcase, label: t('jobBoard.quickFilters.nurse'), active: searchQuery.toLowerCase() === t('jobBoard.quickFilters.nurse').toLowerCase(), action: () => { const term = t('jobBoard.quickFilters.nurse').toLowerCase(); commitSearchQuery(latestSearchQueryRef.current.toLowerCase() === term ? '' : term); } },
 { id: 'engineer', group: 'search', icon: Briefcase, label: t('jobBoard.quickFilters.engineer'), active: searchQuery.toLowerCase() === t('jobBoard.quickFilters.engineer').toLowerCase(), action: () => { const term = t('jobBoard.quickFilters.engineer').toLowerCase(); commitSearchQuery(latestSearchQueryRef.current.toLowerCase() === term ? '' : term); } },
 { id: 'driver', group: 'search', icon: Briefcase, label: t('jobBoard.quickFilters.driver'), active: searchQuery.toLowerCase() === t('jobBoard.quickFilters.driver').toLowerCase(), action: () => { const term = t('jobBoard.quickFilters.driver').toLowerCase(); commitSearchQuery(latestSearchQueryRef.current.toLowerCase() === term ? '' : term); } },
 { id: 'health', group: 'category', icon: Tag, label: t('jobBoard.quickFilters.health'), active: selectedCategory === 'health', action: () => { jobBoardSearchResumeInteractionRef.current = true; setSelectedCategory((prev) => (prev === 'health' ? 'all' : 'health')); } },
 { id: 'parttime', group: 'contract', icon: Tag, label: 'Part-time', active: selectedContract === 'part-time', action: () => { jobBoardSearchResumeInteractionRef.current = true; setSelectedContract((prev) => (prev === 'part-time' ? 'all' : 'part-time')); } },
 { id: 'apprentice', group: 'contract', icon: Tag, label: t('jobBoard.quickFilters.apprenticeship'), active: selectedContract === 'internship', action: () => { jobBoardSearchResumeInteractionRef.current = true; setSelectedContract((prev) => (prev === 'internship' ? 'all' : 'internship')); } },
 ]} />
 </div>

 {/* Single search-utility mount remains the 0-results alert scroll target. */}
 <div id="jobboard-search-utilities">
 <PopularSearchChips onSelect={commitSearchQuery} activeTerm={searchQuery} canton={currentJobBoardCanton} />
 </div>

 {enableJobAlerts && (
 <Suspense fallback={<div className="h-[100px] rounded-xl bg-surface-raised animate-pulse" />}>
 <JobAlertForm
 authUser={authUser}
 authResolved={!authLoading}
 onRequireAuth={onRequireAuth}
 initialKeyword={searchQuery}
 initialCantonCode={boardFilterAlertCantonCode}
 initialLocations={locationSlugFilter && boardRouteAlertLocation ? [boardRouteAlertLocation] : []}
 />
 </Suspense>
 )}
 </div>
 );
 const utilitiesAfterPosition = Math.min(3, displayJobs.length);

 return (
 <JobBoardRailShell isDesktopLg={isDesktopLg} adContext={houseAdContext}>
 <div className="space-y-6">
 {searchSlugFilter && (
 <div className="rounded-xl border border-accent-border bg-accent-subtle p-3 text-sm text-accent flex items-center justify-between gap-3">
 <span className="font-semibold">
 {t('jobBoard.filter.activeSearch', { query: searchSlugFilter })}
 </span>
 <button
 onClick={() => onJobRouteChange?.(undefined, jobBoardReturnCanton)}
 className="px-2 py-1 rounded-md border border-accent-border hover:bg-accent-subtle text-xs font-bold"
 >
 {t('jobBoard.filter.remove')}
 </button>
 </div>
 )}
 {companySlugFilter && (
 <div className="rounded-xl border border-accent-border bg-accent-subtle/60 p-3 text-sm text-accent flex items-center justify-between gap-3">
 <span className="font-semibold">
 {t('jobBoard.filter.activeCompany')}
 </span>
 <button
 onClick={() => onJobRouteChange?.(undefined, jobBoardReturnCanton)}
 className="px-2 py-1 rounded-md border border-accent-border hover:bg-accent-subtle text-xs font-bold"
 >
 {t('jobBoard.filter.remove')}
 </button>
 </div>
 )}
 {locationSlugFilter && (
 <div className="rounded-xl border border-accent-border bg-accent-subtle/60 p-3 text-sm text-accent flex items-center justify-between gap-3">
 <span className="font-semibold inline-flex items-center gap-1.5">
 <MapPin size={14} />
 {locationDisplayName || locationSlugFilter}
 </span>
 <button
 onClick={() => onJobRouteChange?.(undefined, jobBoardReturnCanton)}
 className="px-2 py-1 rounded-md border border-accent-border hover:bg-accent-subtle text-xs font-bold"
 >
 {t('jobBoard.filter.remove')}
 </button>
 </div>
 )}
 {employerBrand && companySlugFilter ? (
 <EmployerBrandHub
 brand={employerBrand}
 locale={locale}
 jobs={employerBrandJobs as any}
 buildJobHref={(job) => {
 const path = buildJobPath(job as any);
 return path.startsWith('http') ? path : `${window.location.origin}${path}`;
 }}
 canonicalUrl={typeof window !== 'undefined' ? window.location.href : ''}
 emitStructuredData={false}
 />
 ) : (
 listingHero
 )}

 {/* «Incolla link»: a short box, only while PASTE_LINK_APPLICATION is on. */}
 {!companySlugFilter && <div className="empty:hidden"><PasteLinkCallout surface="job_list" /></div>}

 {companySlugFilter && companyDisplayName && (
 <div
 key={`company-follow-${companySlugFilter}`}
 data-testid="company-follow-inline-surface"
 className="rounded-xl border border-accent-border bg-accent-subtle/40 p-3 sm:p-4"
 >
 <EmployerHubCta company={companyDisplayName} companyKey={companyFollowJob?.companyKey ?? null} locale={locale} />
 <Suspense fallback={<CompanyFollowPlaceholder />}>
 <CompanyFollowCta
 company={companyDisplayName}
 companyKey={companyFollowJob?.companyKey ?? null}
 locale={locale}
 surface="company_follow_profile"
 userId={userId}
 email={userEmail}
 />
 </Suspense>
 <Suspense fallback={null}>
 <CompanyFollowPopup
 company={companyDisplayName}
 companyKey={companyFollowJob?.companyKey ?? null}
 locale={locale}
 surface="company_follow_profile"
 userId={userId}
 email={userEmail}
 authLoading={authLoading}
 />
 </Suspense>
 </div>
 )}

 {spontaneousApplicationsEnabled && companySlugFilter && companyDisplayName && (
 <Suspense fallback={null}>
 <SpontaneousChannelsSection
 mode="company"
 companySlug={companySlugFilter}
 company={companyDisplayName}
 companyKey={companyFollowJob?.companyKey ?? null}
 offerAvailable={spontaneousOfferAvailable}
 onApply={handleSpontaneousApply}
 />
 </Suspense>
 )}

 {/* ─── Search & Filters ─── */}
 <div id="job-board-search" tabIndex={-1} className="space-y-3 scroll-mt-20 focus:outline-none">
 {/* Hero search bar */}
 <div className="relative group">
 <div className="absolute inset-0 bg-gradient-to-r from-info-strong/20 via-success-strong/20 to-info-strong/20 rounded-2xl blur-xl opacity-0 group-focus-within:opacity-100 transition-opacity duration-300" />
 <div className="relative flex items-center bg-surface rounded-2xl border-2 border-edge group-focus-within:border-accent shadow-sm group-focus-within:shadow-lg group-focus-within:shadow-accent/10 transition-[color,background-color,border-color,box-shadow] duration-200">
 <Search className="ml-4 w-5 h-5 text-muted group-focus-within:text-accent transition-colors shrink-0" />
 <input
 ref={searchInputRef}
 type="text"
 placeholder={t('jobBoard.searchPlaceholder')}
 defaultValue={searchQuery}
 onChange={(e) => {
 const next = e.target.value;
 jobBoardSearchResumeInteractionRef.current = true;
 if (searchDebounceTimerRef.current) clearTimeout(searchDebounceTimerRef.current);
 searchDebounceTimerRef.current = setTimeout(() => applySearchQuery(next), 200);
 }}
 onKeyDown={(e) => {
 if (e.key === 'Enter') {
 e.preventDefault();
 commitSearchQuery(e.currentTarget.value);
 }
 }}
 className="flex-1 px-3 py-3.5 sm:py-4 text-base sm:text-lg bg-transparent text-heading placeholder:text-muted focus:outline-none"
 aria-label={t('jobBoard.searchPlaceholder')}
 />
 {searchQuery && (
 <button
 type="button"
 onClick={() => commitSearchQuery('')}
 className="p-2 mr-1 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-muted hover:text-body hover:bg-surface-raised transition-colors"
 aria-label="Clear search"
 >
 <X className="w-4 h-4" />
 </button>
 )}
 {/* Keyboard shortcut hint — desktop only */}
 {!searchQuery && (
 <kbd className="hidden sm:inline-flex items-center gap-0.5 mr-4 px-2 py-1 text-xs font-medium text-muted bg-surface-raised rounded-md border border-edge select-none">
 ⌘K
 </kbd>
 )}
 </div>
 </div>

 {/* Autocomplete suggestions — min-h prevents CLS when suggestions appear */}
 <div className={autocompleteSuggestions.length > 0 ? 'min-h-[32px]' : ''}>
 {autocompleteSuggestions.length > 0 && (
 <div className="flex flex-wrap items-center gap-1.5">
 <span className="text-sm text-muted flex-shrink-0">{t('search.autocomplete') || 'Suggerimenti:'}</span>
 {autocompleteSuggestions.map((s) => (
 <button
 key={s}
 type="button"
 onClick={() => commitSearchQuery(s)}
 className="inline-flex items-center px-2.5 py-1 min-h-[44px] rounded-full text-xs bg-accent-subtle text-accent border border-accent-border hover:bg-accent-subtle transition-colors"
 >
 {s}
 </button>
 ))}
 </div>
 )}
 </div>

 <section className="mb-3 overflow-hidden rounded-2xl border border-edge bg-surface/80" data-testid="jobboard-swiss-map-container">
  <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
   <h2 className="flex items-center gap-2 font-display text-sm font-bold text-heading sm:text-base">
    <MapPin className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
    {t('jobBoard.map.title')}
   </h2>
   <button
    type="button"
    onClick={() => setShowSwissBubbleMap((previous) => !previous)}
    className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-3 text-sm font-semibold text-accent hover:bg-accent-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    aria-expanded={showSwissBubbleMap}
    aria-controls="jobboard-swiss-map-content"
   >
    {t(showSwissBubbleMap ? 'jobBoard.map.close' : 'jobBoard.map.open')}
   </button>
  </div>
  {showSwissBubbleMap && (
   <div id="jobboard-swiss-map-content" className="border-t border-edge px-3 pb-4 pt-3 sm:px-5">
    <Suspense fallback={<p className="py-4 text-sm text-subtle" role="status">{t('jobBoard.map.loading')}</p>}>
     <SwissBubbleMap
      mode={mapMode}
      cantonCodes={mapCantonCodes}
      cantons={swissCantonMapData}
      cities={swissCityMapData}
      totalJobsByCanton={totalJobsByCanton}
      locale={locale}
      copy={swissMapCopy}
      buildCityHref={buildSwissCityMapHref}
     />
    </Suspense>
   </div>
  )}
 </section>

 {/* High-intent quick filters stay above results; role/category discovery
     moves after the first result block below. */}
 <div role="group" aria-label={t('jobBoard.quickFilters.label')}>
 {/* Time & Location */}
 <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
 <JobBoardQuickFilterChips chips={[
 { id: 'today', group: 'date', icon: Clock, label: t('jobBoard.quickFilters.today'), active: selectedDateRange === '24h', action: () => { jobBoardSearchResumeInteractionRef.current = true; setSelectedDateRange((prev) => (prev === '24h' ? 'all' : '24h')); } },
 { id: '3days', group: 'date', icon: Clock, label: t('jobBoard.quickFilters.3days'), active: selectedDateRange === '3d', action: () => { jobBoardSearchResumeInteractionRef.current = true; setSelectedDateRange((prev) => (prev === '3d' ? 'all' : '3d')); } },
 { id: '7days', group: 'date', icon: Clock, label: t('jobBoard.quickFilters.7days'), active: selectedDateRange === '7d', action: () => { jobBoardSearchResumeInteractionRef.current = true; setSelectedDateRange((prev) => (prev === '7d' ? 'all' : '7d')); } },
 ...quickLocations.map(({ value, label }) => ({ id: value, group: 'location' as const, icon: MapPin, label, active: selectedLocation === value, action: () => { jobBoardSearchResumeInteractionRef.current = true; setSelectedLocation((prev) => (prev === value ? 'all' : value)); } })),
 ]} />
 </div>
 </div>

 {/* Filter toggle bar — wraps so the saved-jobs pill (#4466) never forces
 horizontal overflow on narrow mobile widths. */}
 <div className="flex flex-wrap items-center gap-2">
 <button
 type="button"
 onClick={() => setFiltersExpanded(!filtersExpanded)}
 className={`inline-flex items-center gap-2 px-3.5 py-2 min-h-[44px] text-sm font-medium rounded-xl border transition-colors ${
 filtersExpanded || activeFilterCount > 0
 ? 'bg-accent-subtle border-accent-border text-accent'
 : 'bg-surface border-edge text-subtle hover:bg-surface-raised'
 }`}
 aria-expanded={filtersExpanded}
 aria-label={t('jobBoard.filter.toggle') || 'Toggle filters'}
 data-job-board-filter-control
 >
 <SlidersHorizontal className="w-4 h-4" />
 {t('jobBoard.filter.filters') || 'Filtri'}
 {activeFilterCount > 0 && (
 <span className="inline-flex items-center justify-center w-5 h-5 text-xs font-bold rounded-full bg-accent-strong text-on-accent">
 {activeFilterCount}
 </span>
 )}
 </button>

 {/* Quick"New only" pill — always visible */}
 <button
 type="button"
 onClick={() => setShowNewOnly(!showNewOnly)}
 className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-sm font-medium rounded-xl border transition-[color,background-color,border-color,box-shadow] ${
 showNewOnly
 ? 'bg-accent-strong border-accent text-on-accent hover:bg-accent-strong-hover shadow-sm shadow-accent/20'
 : 'bg-surface border-edge text-subtle hover:bg-surface-raised'
 }`}
 aria-label={t('jobBoard.filter.newOnly')}
 aria-pressed={showNewOnly}
 data-job-board-filter-control
 >
 <Sparkles className="w-3.5 h-3.5" />
 {t('jobBoard.filter.newOnly')}
 </button>

 {/* Saved-jobs view toggle (#4466) — same mechanics as the new-only pill,
 with a persistent total-saved counter badge. */}
 <button
 type="button"
 onClick={() => {
 const next = !showSavedOnly;
 if (next && !authUser?.uid) {
 const pendingStored = requestSavedFilterSignIn();
 Analytics.trackEvent('save_signin_prompt_shown', { surface: 'saved_filter_pill', pending_stored: pendingStored });
 return;
 }
 setShowSavedOnly(next);
 if (next) {
 Analytics.trackEvent('saved_list_viewed', { saved_count: savedJobs.length });
 }
 }}
 className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-sm font-medium rounded-xl border transition-[color,background-color,border-color,box-shadow] ${
 showSavedOnly
 ? 'bg-accent-strong border-accent text-on-accent hover:bg-accent-strong-hover shadow-sm shadow-accent/20'
 : 'bg-surface border-edge text-subtle hover:bg-surface-raised'
 }`}
 aria-label={t('jobBoard.filter.saved')}
 aria-pressed={showSavedOnly}
 data-job-board-filter-control
 >
 <Bookmark className={`w-3.5 h-3.5 ${savedJobs.length > 0 && !showSavedOnly ? 'fill-current text-accent' : ''}`} />
 {t('jobBoard.filter.saved')}
 {savedJobs.length > 0 && (
 <span className={`inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1 rounded-full text-xs font-bold ${
 showSavedOnly ? 'bg-surface text-accent' : 'bg-accent-subtle text-accent'
 }`}>
 {savedJobs.length}
 </span>
 )}
 </button>

 {/* Reset all filters */}
 {activeFilterCount > 0 && (
 <button
 type="button"
 onClick={resetAllFilters}
 className="ml-auto inline-flex items-center gap-1 px-3 py-2 min-h-[44px] text-xs font-semibold text-danger hover:text-danger hover:bg-danger-subtle rounded-lg transition-colors"
 aria-label={t('jobBoard.filter.resetAll') || 'Reset all filters'}
 data-job-board-filter-control
 >
 <X className="w-3.5 h-3.5" />
 {t('jobBoard.filter.resetAll') || 'Reset'}
 </button>
 )}
 </div>

 {/* Wait for auth before consuming the one-time handoff: App keys JobBoard by user ID. */}
 {(spontaneousApplicationsEnabled || hasSpontaneousEntry) && !companySlugFilter && (
 <Suspense fallback={null}>
 <SpontaneousChannelsSection
 mode="search"
 query={searchQuery}
 offerAvailable={spontaneousOfferAvailable}
 offerReady={authResolved && !newsletterAutologinInFlight && assistedApplicationVariantReady}
 onApply={handleSpontaneousApply}
 />
 </Suspense>
 )}
 {sumUpPaymentRecoveryBannerJsx}
 {exitQuestionRequested && <AssistedApplicationExitQuestion />}
 {spontaneousOfferJsx}

 {/* Expandable filter panel — uses max-h transition to prevent CLS */}
 <div className={`transition-[max-height,opacity] duration-200 ease-out overflow-hidden ${filtersExpanded ? 'max-h-[500px] opacity-100' : 'max-h-0 opacity-0'}`}>
 <div className="bg-surface/50 p-3 sm:p-4 rounded-xl border border-edge">
 <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-3">
 <div className="relative">
 <select
 value={selectedLocation}
 onChange={(e) => { jobBoardSearchResumeInteractionRef.current = true; setSelectedLocation(e.target.value); }}
 className={`w-full appearance-none pl-3 pr-8 py-2.5 min-h-[44px] text-sm rounded-xl border transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-transparent truncate ${
 selectedLocation !== 'all'
 ? 'border-accent-border bg-accent-subtle text-accent'
 : 'border-edge bg-surface text-heading'
 }`}
 aria-label={t('jobBoard.filter.location')}
 >
 <option value="all">{t('jobBoard.filter.allLocations')}</option>
 {uniqueLocalities.map((loc) => (
 <option key={loc.value} value={loc.value}>
 {loc.label}
 </option>
 ))}
 </select>
 <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-muted pointer-events-none" />
 </div>

 <div className="relative">
 <select
 value={selectedSectorFamily ? uniqueSectors.find((sec) => sec.family === selectedSectorFamily)?.value ?? 'all' : 'all'}
 onChange={(e) => { jobBoardSearchResumeInteractionRef.current = true; setSelectedSector(e.target.value); }}
 className={`w-full appearance-none pl-3 pr-8 py-2.5 min-h-[44px] text-sm rounded-xl border transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-transparent truncate ${
 selectedSector !== 'all'
 ? 'border-accent-border bg-accent-subtle text-accent'
 : 'border-edge bg-surface text-heading'
 }`}
 aria-label={t('jobBoard.filter.sector')}
 >
 <option value="all">{t('jobBoard.filter.allSectors')}</option>
 {uniqueSectors.map((sec) => (
  <option key={sec.family} value={sec.value}>
   {sec.label}
  </option>
 ))}
 </select>
 <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-muted pointer-events-none" />
 </div>

 <div className="relative">
 <select
 value={selectedCategory}
 onChange={(e) => { jobBoardSearchResumeInteractionRef.current = true; setSelectedCategory(e.target.value as JobCategory | 'all'); }}
 className={`w-full appearance-none pl-3 pr-8 py-2.5 min-h-[44px] text-sm rounded-xl border transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-transparent ${
 selectedCategory !== 'all'
 ? 'border-accent-border bg-accent-subtle text-accent'
 : 'border-edge bg-surface text-heading'
 }`}
 aria-label={t('jobBoard.filter.category')}
 >
 {categories.map((c) => (
 <option key={c.value} value={c.value}>
 {t(c.labelKey)}
 </option>
 ))}
 </select>
 <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-muted pointer-events-none" />
 </div>

 <div className="relative">
 <select
 value={selectedContract}
 onChange={(e) => { jobBoardSearchResumeInteractionRef.current = true; setSelectedContract(e.target.value as ContractType | 'all'); }}
 className={`w-full appearance-none pl-3 pr-8 py-2.5 min-h-[44px] text-sm rounded-xl border transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-transparent ${
 selectedContract !== 'all'
 ? 'border-accent-border bg-accent-subtle text-accent'
 : 'border-edge bg-surface text-heading'
 }`}
 aria-label={t('jobBoard.filter.contract')}
 >
 {contracts.map((c) => (
 <option key={c.value} value={c.value}>
 {t(c.labelKey)}
 </option>
 ))}
 </select>
 <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-muted pointer-events-none" />
 </div>

 <div className="relative">
 <select
 value={selectedCompany}
 onChange={(e) => { jobBoardSearchResumeInteractionRef.current = true; setSelectedCompany(e.target.value); }}
 className={`w-full appearance-none pl-3 pr-8 py-2.5 min-h-[44px] text-sm rounded-xl border transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-transparent truncate ${
 selectedCompany !== 'all'
 ? 'border-accent-border bg-accent-subtle text-accent'
 : 'border-edge bg-surface text-heading'
 }`}
 aria-label={t('jobBoard.filter.company')}
 >
 <option value="all">{t('jobBoard.filter.allCompanies')}</option>
 {uniqueCompanies.map((c) => (
 <option key={c} value={c.toLowerCase()}>
 {c}
 </option>
 ))}
 </select>
 <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-muted pointer-events-none" />
 </div>

 <div className="relative">
 <select
 value={selectedDateRange}
 onChange={(e) => { jobBoardSearchResumeInteractionRef.current = true; setSelectedDateRange(e.target.value as DateRange); }}
 className={`w-full appearance-none pl-3 pr-8 py-2.5 min-h-[44px] text-sm rounded-xl border transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-transparent ${
 selectedDateRange !== 'all'
 ? 'border-accent-border bg-accent-subtle text-accent'
 : 'border-edge bg-surface text-heading'
 }`}
 aria-label={t('jobBoard.filter.dateRange')}
 >
 {dateRanges.map((d) => (
 <option key={d.value} value={d.value}>
 {t(d.labelKey)}
 </option>
 ))}
 </select>
 <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-muted pointer-events-none" />
 </div>
 </div>
 </div>
 </div>

 {/* Related search suggestions — overflow-hidden transition prevents CLS */}
 <div className={`transition-[max-height,opacity] duration-200 overflow-hidden ${searchQuery.trim() && relatedSearchSuggestions.length > 0 ? 'max-h-[200px] opacity-100' : 'max-h-0 opacity-0'}`}>
 {searchQuery.trim() && relatedSearchSuggestions.length > 0 && (
 <div className="rounded-xl border border-accent-border bg-accent-subtle/50 bg-accent-subtle p-3">
 <div className="flex items-center gap-2 mb-2">
 <Search className="w-4 h-4 text-accent" />
 <p className="text-xs font-semibold uppercase tracking-wide text-accent">Ricerche correlate</p>
 </div>
 <div className="flex flex-wrap gap-2">
 {relatedSearchSuggestions.map((term, i) => {
 const href = buildPath({ activeTab: 'job-board' as any, jobBoardCanton: JOB_BOARD_CANTON_AGGREGATE, jobSlug: buildSearchSlug(term, locale) }, locale);
 return (
 <a
 key={`${term}-${i}`}
 href={href}
 onClick={(e) => {
 e.preventDefault();
 navigateToRelatedSearch(term);
 }}
 className="text-xs px-2.5 py-1.5 min-h-[44px] inline-flex items-center rounded-full bg-surface/40 text-accent border border-accent-border hover:bg-accent-subtle transition-colors"
 >
 {term}
 </a>
 );
 })}
 </div>
 </div>
 )}
 </div>
 </div>

 {resumeJobBoardSearch && (
 <ResumeJobSearch
 search={resumeJobBoardSearch}
 cantonLabel={getCantonI18nParams(resumeJobBoardSearch.canton).canton}
 onResume={handleResumeJobBoardSearch}
 onClear={handleClearJobBoardSearchResume}
 />
 )}

 {boardFilterAlertCtaJsx}
 {boardFilterAlertAuthPromptJsx}

 {/* A neutral, useful recommendation slot exists before Remote Config resolves.
     The flag only opts into popularity ranking; false keeps ordinary job cards. */}
 <div ref={trendingSectionRef}>
 <TrendingSection
 trendingJobs={recommendationJobs.map((j) => ({
 ...j,
 logoUrl: companyLogoUrl(j),
 href: j.slug ? buildPath({ activeTab: 'job-board' as any, jobSlug: j.slug }, locale) : undefined,
 }))}
 popularity={enablePersonalization ? deferredPopularity : EMPTY_JOB_POPULARITY}
 heading={t('jobBoard.recommendations.heading')}
 ariaLabel={t('jobBoard.recommendations.heading')}
 emptyLabel={t(resultsResolving ? 'jobBoard.loadingResults' : 'jobBoard.noResults')}
 onJobClick={(slug) => {
 Analytics.trackSelectContent('trending_section_click', slug);
 const job = recommendationJobs.find((j) => j.slug === slug);
 if (job) openDetail(job);
 }}
 />
 </div>

 {/* ── Personalization notices (no empty wrapper when the flag resolves) ── */}
 {enablePersonalization && ((!newJobsDismissed && returnVisitNewJobsCount > 0) || showSinceLastVisitOnly || isPersonalizationActive || (jobMatchAlertVisible && userId && userEmail)) && (
 <div className="space-y-3">
 {(!newJobsDismissed || showSinceLastVisitOnly) && (returnVisitNewJobsCount > 0 || showSinceLastVisitOnly) && (
 <NewJobsCounter
 newJobsCount={returnVisitNewJobsCount}
 isActive={showSinceLastVisitOnly}
 onToggle={toggleReturnVisitNewJobs}
 onDismiss={() => setNewJobsDismissed(true)}
 onImpression={trackReturnVisitNewJobsImpression}
 />
 )}
 {isPersonalizationActive && (
 <div
 role="status"
 className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-accent-subtle border border-accent-border text-xs font-medium text-accent transition-opacity duration-300 ease-in motion-reduce:transition-none"
 >
 <UserCheck className="w-3.5 h-3.5" />
 Personalizzato per te
 </div>
 )}
 {jobMatchAlertVisible && userId && userEmail && (
 <Suspense fallback={null}>
 <JobMatchAlertCta
 userId={userId}
 email={userEmail}
 locale={locale}
 onImpression={() => trackJobAlertCtaShownOnce('job_match_pill', jobMatchAlertCategoryLabel)}
 categoryLabel={jobMatchAlertCategoryLabel}
 cantonCode={jobMatchAlertCantonCode}
 onAccepted={() => Analytics.trackJobAlertCtaClick('job_match_pill', 'accept', jobMatchAlertCategoryLabel)}
 onSubscribed={() => {
 Analytics.trackJobAlertCtaClick('job_match_pill', 'success', jobMatchAlertCategoryLabel);
 Analytics.trackJobAlertCreated({
 keywords: jobMatchAlertCategoryLabel,
 location: jobMatchAlertCantonCode || '',
 frequency: 'weekly',
 surface: 'job_match_pill',
 });
 Analytics.trackJobMatchAlertSignup(jobMatchAlertCategoryLabel, jobMatchAlertCantonCode);
 // Review PR #4338, bug G: keep the shared getUserAlerts cache correct.
 invalidateUserAlertsCache();
 // Bug F sibling (review PR #4338): JobMatchAlertCta has the identical
 // idle/submitting/success/error state machine as JobBoardFilterAlertCta —
 // delay hiding it so its own "Alert attivato ✓" success state has time
 // to actually paint before the parent unmounts it via
 // jobMatchAlertVisible flipping false.
 if (jobMatchAlertHideTimerRef.current !== null) window.clearTimeout(jobMatchAlertHideTimerRef.current);
 jobMatchAlertHideTimerRef.current = window.setTimeout(() => {
 jobMatchAlertHideTimerRef.current = null;
 setJobMatchAlertEligible(false);
 }, 2500);
 }}
 onErrored={() => {
 Analytics.trackJobAlertCtaClick('job_match_pill', 'error', jobMatchAlertCategoryLabel);
 }}
 />
 </Suspense>
 )}

 </div>
 )}

 <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-3 min-h-[28px]">
 <p className="text-xs sm:text-sm text-muted" aria-live="polite">
 {resultsResolving
 ? t('jobBoard.loadingResults')
 : isMobile && filteredJobs.length > 0
 ? t('jobBoard.showingNJobs', { count: String(displayJobs.length), total: String(filteredJobs.length) })
 : t('jobBoard.resultsCount', { count: String(filteredJobs.length) })}
 </p>
 <label className="flex items-center gap-2 text-xs sm:text-sm text-muted sm:ml-auto">
  {t('jobBoard.sort.label')}
  <select
   value={sortMode}
   onChange={(e) => { setSortMode(e.target.value as JobListSort); setPage(1); setMobileJobLimit(10); }}
   className="min-h-[44px] rounded-xl border border-edge bg-surface px-2 text-sm text-heading focus-visible:ring-2 focus-visible:ring-accent"
  >
   <option value="relevance">{t('jobBoard.sort.relevance')}</option>
   <option value="date">{t('jobBoard.sort.date')}</option>
   <option value="salary">{t('jobBoard.sort.salary')}</option>
  </select>
 </label>
 {!isMobile && renderPagination()}
 </div>

 {catalogFailedNoticeJsx}

 {searchCorrection && !resultsResolving && (
  <p data-testid="job-board-search-corrected" className="text-xs sm:text-sm text-body">
   {t('jobBoard.search.corrected', {
    query: deferredSearchQuery.trim(),
    corrected: normalizeSearchText(deferredSearchQuery).split(' ').map((word) => searchCorrection.get(word) ?? word).join(' '),
   })}
  </p>
 )}

 {salaryRangeFilter.min !== null && (
 <div className="flex items-center gap-2 text-xs text-muted -mt-1 mb-1">
 <span>
 {t('jobBoard.salaryRangeFilter.active', {
 min: salaryRangeFilter.min.toLocaleString('de-CH'),
 max: (salaryRangeFilter.max ?? salaryRangeFilter.min).toLocaleString('de-CH'),
 })}
 </span>
 <button type="button" onClick={clearSalaryRangeFilter} className="underline hover:text-link">
 {t('jobBoard.salaryRangeFilter.clear')}
 </button>
 </div>
 )}

 <div id="job-board-results" tabIndex={-1} className="space-y-3 min-h-[600px] scroll-mt-20 focus:outline-none">
 {/* While the authoritative results are still resolving (provisional
 first-page count or in-flight fallback pools), hide the count banners
 and provisional cards — the skeleton below stands in their place. */}
 {!resultsResolving && (
 <>
 {isUsingSearchFallback && (
 <div
 role="status"
 aria-live="polite"
 className="rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-body"
 >
 <div className="flex items-start gap-2">
 <Search className="w-4 h-4 mt-0.5 shrink-0 text-warning-strong" />
 <div>
 <p className="font-semibold font-display text-strong">
 {t('jobBoard.searchFallback.title', { query: deferredSearchQuery.trim() })}
 </p>
 <p className="text-xs text-subtle mt-1">
 {t('jobBoard.searchFallback.hint')}
 </p>
 </div>
 </div>
 </div>
 )}
 {isCrossCantonFallback && (
 <div
 role="status"
 aria-live="polite"
 className="rounded-xl border border-info-border bg-info-subtle px-4 py-3 text-sm text-body"
 >
 <div className="flex items-start gap-2">
 <Search className="w-4 h-4 mt-0.5 shrink-0 text-info-strong" />
 <div>
 <p className="font-semibold font-display text-strong">
 {t('jobBoard.crossCantonFallback.title', { query: deferredSearchQuery.trim(), count: String(filteredJobs.length), ...cantonI18n })}
 </p>
 <p className="text-xs text-subtle mt-1">
 {t('jobBoard.crossCantonFallback.hint')}
 </p>
 </div>
 </div>
 </div>
 )}
 {isBroadenedSearch && (
 <div
 role="status"
 aria-live="polite"
 className="rounded-xl border border-info-border bg-info-subtle px-4 py-3 text-sm text-body"
 >
 <div className="flex items-start gap-2">
 <Search className="w-4 h-4 mt-0.5 shrink-0 text-info-strong" />
 <div>
 <p className="font-semibold font-display text-strong">
 {t('jobBoard.broadenedSearch.title', { query: deferredSearchQuery.trim(), count: String(filteredJobs.length), ...cantonI18n })}
 </p>
 <p className="text-xs text-subtle mt-1">
 {t('jobBoard.broadenedSearch.hint')}
 </p>
 </div>
 </div>
 </div>
 )}
 {isCrossLocaleFallback && (
 <div
 role="status"
 aria-live="polite"
 className="rounded-xl border border-info-border bg-info-subtle px-4 py-3 text-sm text-body"
 >
 <div className="flex items-start gap-2">
 <Search className="w-4 h-4 mt-0.5 shrink-0 text-info-strong" />
 <div>
 <p className="font-semibold font-display text-strong">
 {t('jobBoard.crossLocaleFallback.title', { query: deferredSearchQuery.trim(), count: String(filteredJobs.length) })}
 </p>
 <p className="text-xs text-subtle mt-1">
 {t('jobBoard.crossLocaleFallback.hint')}
 </p>
 </div>
 </div>
 </div>
 )}
 {isBroadenedCompanyScope && (
 <div
 role="status"
 aria-live="polite"
 className="rounded-xl border border-info-border bg-info-subtle px-4 py-3 text-sm text-body"
 >
 <div className="flex items-start gap-2">
 <Briefcase className="w-4 h-4 mt-0.5 shrink-0 text-info-strong" />
 <div>
 <p className="font-semibold font-display text-strong">
 {t('jobBoard.companyBroaden.title', { company: companyDisplayName ?? '', count: String(filteredJobs.length), ...cantonI18n })}
 </p>
 <p className="text-xs text-subtle mt-1">
 {t('jobBoard.companyBroaden.hint')}
 </p>
 </div>
 </div>
 </div>
 )}
 {displayJobs.map((job, idx) => {
 const pos = idx + 1;
 // One in-feed ad after every Nth card (shared `shouldPlaceInfeedAd`
 // cadence: 3, 6, 9, …), never after the last loaded card.
 // `initialFilterCanton` is the URL-driven canton this page landed on. It is
 // passed through so the active Ticino treatment (services/adsenseSlots.ts
 // INFEED_AD_AB_TEST_SUPPRESSED_CANTONS) can suppress the manual slot on that
 // specific canton listing without touching any other list.
 const showAd = shouldPlaceInfeedAd(pos, {
   canton: initialFilterCanton,
   adExperimentActive,
 }) && pos < displayJobs.length;
 return (
 <React.Fragment key={job.id || job.slug || idx}>
 {renderJobCard(job, listing.alsoFrom.get(job.id))}
 {showAd && renderInfeedAd(`main-${idx}`, adExperimentVariant)}
 {!resultsResolving && pos === utilitiesAfterPosition && postFirstResultsUtilities}
 </React.Fragment>
 );
 })}
 </>
 )}

 {/* Animated loader while results resolve (empty-while-fetching OR a
 provisional first-page count) — rotating reassurance + shimmer cards
 sized to the loaded layout so the count + cards reconcile in place (no
 CLS) and the user never sees a bare "0 risultati" mid-fetch (#2968). */}
 {resultsResolving && (
 <JobBoardResultsLoader
  cards={loadingCardCount}
  infeedAdSlots={loadingInfeedAdSlots}
 />
 )}

 {filteredJobs.length === 0 && !resultsResolving && showSavedOnly && (
 <div className="text-center py-12 text-muted">
 <Bookmark className="w-10 h-10 mx-auto mb-3 opacity-30" />
 <p className="font-medium">{t('jobBoard.saved.emptyTitle')}</p>
 <p className="text-sm mt-1">{t('jobBoard.saved.emptyHint')}</p>
 </div>
 )}

 {filteredJobs.length === 0 && !resultsResolving && !showSavedOnly && !catalogLoadFailed && (
 <div className="text-center py-12 text-muted">
 <Briefcase className="w-10 h-10 mx-auto mb-3 opacity-30" />
 <p className="font-medium">{t('jobBoard.noResults')}</p>
 <p className="text-sm mt-1">{t('jobBoard.noResultsHint')}</p>

 {/* Smart 0-results: fuzzy "did you mean" suggestions (issue #4301) */}
 {zeroResultSuggestions.length > 0 && (
 <div className="mt-4">
 <p className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">
 {t('jobBoard.zeroResults.suggestionsLabel')}
 </p>
 <div className="flex flex-wrap justify-center gap-2">
 {zeroResultSuggestions.map((term) => (
 <button
 key={term}
 type="button"
 onClick={() => commitSearchQuery(term)}
 className="px-3 py-1.5 min-h-11 rounded-full text-xs font-medium bg-accent-subtle text-accent border border-accent-border hover:bg-accent-subtle transition-colors"
 >
 {term}
 </button>
 ))}
 </div>
 </div>
 )}

 {/* 0-results job-alert CTA: points at the already-mounted JobAlertForm
 below (id="jobboard-search-utilities" anchor), already prefilled via
 its initialKeyword={searchQuery} prop — no second form instance. */}
 {enableJobAlerts && deferredSearchQuery.trim() && (
 <button
 type="button"
 onClick={() => document.getElementById('jobboard-search-utilities')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
 className="mt-5 inline-flex items-center gap-1.5 px-4 py-2.5 min-h-11 rounded-xl text-sm font-semibold bg-accent-strong text-on-accent hover:opacity-90 transition-opacity"
 >
 {t('jobBoard.zeroResults.alertCta', { query: deferredSearchQuery.trim() })}
 </button>
 )}
 </div>
 )}
 {displayJobs.length === 0 && !resultsResolving && postFirstResultsUtilities}
 </div>

 {/* Mobile: infinite scroll sentinel. min-h matches the spinner row's real
 height (py-6 + h-5 = 68px) so the container doesn't shrink by 20px when
 hasMoreMobileJobs flips false at end-of-list (in-viewport layout shift). */}
 <div className="min-h-[68px] sm:hidden">
 {hasMoreMobileJobs && (
 <div ref={jobSentinelRef} className="flex justify-center items-center py-6">
 <div className="h-5 w-5 border-2 border-accent border-t-transparent rounded-full animate-spin" />
 <span className="ml-2 text-sm text-muted">{t('jobBoard.loadMore')}…</span>
 </div>
 )}
 </div>

 <div className="flex flex-wrap items-center justify-center sm:justify-end gap-3">
 {!isMobile && renderPagination()}
 </div>

 {/* AdSense — end of list */}
 {(filteredJobs.length > 0 || (resultsResolving && isUnfilteredListing)) && (
 <React.Fragment key={`endlist-${adRefreshKey}`}>
 <JobListEndAd className="mt-6 mb-4" />
 </React.Fragment>
 )}

 {enableJobAlerts && filteredJobs.length >= 3 && (
 <Suspense fallback={<div className="mt-6 rounded-2xl border border-edge bg-surface-raised animate-pulse min-h-[280px]" aria-hidden="true" />}>
 <JobAlertEndCard
 keyword={deferredSearchQuery.trim()}
 userId={userId}
 authResolved={authResolved}
 />
 </Suspense>
 )}

 {/* `visible`: the board is mounted hidden while the static snapshot is on
 screen, and a fixed prompt would take the popup slot without being seen. */}
 <div className="contents visible">
 {enableJobAlerts && (
 <Suspense fallback={null}>
 <JobAlertStickyBanner
 userId={userId}
 email={userEmail}
 locale={locale}
 authResolved={authResolved}
 keyword={deferredSearchQuery.trim()}
 cantonCode={boardFilterAlertCantonCode}
 onRequireAuth={onRequireAuth}
 onSubscribed={() => invalidateUserAlertsCache()}
 />
 </Suspense>
 )}
 {savedJobsNudgeJsx}
 </div>

 {jobDetailPromptJsx}
 {jobViewersActivityPromptJsx}

 {authGateModalJsx}

 {/* Layer 2D — Internal linking: Strumenti correlati sidebar block. */}
 <aside
 aria-label={t('seoLinks.jobBoard.title')}
 data-testid="jobboard-seo-sidebar"
 className="rounded-2xl border border-edge bg-surface p-4"
 >
 <h3 className="text-sm font-bold text-heading mb-2">{t('seoLinks.jobBoard.title')}</h3>
 <ul className={`grid grid-cols-1 gap-2 list-none p-0 m-0 ${[!killSwitches.jobMarket, !killSwitches.weeklyEmployers, !killSwitches.healthPremiums, true].filter(Boolean).length > 1 ? 'sm:grid-cols-2' : ''}`}>
 {!killSwitches.jobMarket && (
 <li>
 <a
 href={buildJobMarketHubPath(locale)}
 className="inline-flex items-center gap-2 text-xs text-subtle hover:text-accent transition-colors no-underline py-1"
 >
 <TrendingUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
 {t('seoLinks.jobBoard.jobMarket')}
 </a>
 </li>
 )}
 {!killSwitches.weeklyEmployers && (
 <li>
 <a
 href={buildCurrentWeekPath(locale, 'ticino')}
 className="inline-flex items-center gap-2 text-xs text-subtle hover:text-accent transition-colors no-underline py-1"
 >
 <Building2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
 {t('seoLinks.jobBoard.employers')}
 </a>
 </li>
 )}
 {!killSwitches.healthPremiums && (
 <li>
 <a
 href={buildHealthPremiumsCantonPath(locale, 'ticino')}
 className="inline-flex items-center gap-2 text-xs text-subtle hover:text-success transition-colors no-underline py-1"
 >
 <Heart className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
 {t('seoLinks.jobBoard.healthPremiums')}
 </a>
 </li>
 )}
 <li>
 <a
 href={buildPath({ activeTab: 'stats', statsSubTab: 'salary-compare' }, locale)}
 className="inline-flex items-center gap-2 text-xs text-subtle hover:text-accent transition-colors no-underline py-1"
 >
 <Calculator className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
 {t('seoLinks.jobBoard.salary')}
 </a>
 </li>
 </ul>
 </aside>

 <div className="bg-gradient-to-br from-info-subtle to-accent-subtle rounded-2xl p-6 border border-info-border">
 <div className="flex flex-col md:flex-row items-center gap-4 text-center md:text-left">
 <div className="flex-shrink-0 p-3 bg-info-subtle rounded-xl">
 <Building2 className="w-8 h-8 text-info" />
 </div>
 <div className="flex-1">
 <h3 className="font-bold font-display text-heading text-lg">{t('jobBoard.cta.title', cantonI18n)}</h3>
 <p className="text-sm text-subtle mt-1">{t('jobBoard.cta.description')}</p>
 </div>
 <button
 onClick={() => {
 Analytics.trackSelectContent('job_board_cta', 'company_post_job');
 onPostJob?.();
 }}
 className="inline-flex items-center gap-2 px-5 py-2.5 bg-info-strong hover:bg-info-strong-hover text-on-accent font-semibold rounded-xl transition-colors text-sm whitespace-nowrap cursor-pointer"
 >
 <Mail className="w-4 h-4" />
 {t('jobBoard.cta.button')}
 </button>
 </div>
 </div>
 </div>
 </JobBoardRailShell>
 );
};

export default React.memo(JobBoard);
