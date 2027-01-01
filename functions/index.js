import { purgeConciergeEligibility } from './src/applicationConciergeEligibility.js';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import { createJobsSourceRelayHandler } from './src/jobsSourceRelay.js';
import { SOURCE_RELAY_GCP_INVOKER_SERVICE_ACCOUNT } from './src/sourceRelayConfig.js';
import {
 ensureAdminApp,
 handleResendWebhookRequest,
} from './src/newsletterResendWebhookCore.js';
import { handleMailgunWebhookRequest } from './src/newsletterMailgunWebhookCore.js';
import { handleMailjetWebhookRequest } from './src/newsletterMailjetWebhookCore.js';
import { handleMailtrapWebhookRequest } from './src/newsletterMailtrapWebhookCore.js';
import { handleMailerooWebhookRequest } from './src/newsletterMailerooWebhookCore.js';
import { handleSubscriptionManagement } from './src/newsletterSubscriptionManagement.js';
import { resolveAutologinPolicy } from './src/lib/autologinCode.js';
import { resolveNewsletterTokenPolicy } from './src/lib/newsletterActionToken.js';
import { sendNewsletterConfirmationEmail } from './src/newsletterConfirmationEmail.js';
import { sendNewsletterWelcomeEmail } from './src/newsletterWelcomeEmail.js';
import { handleSendCalculatorReport } from './src/sendCalculatorReport.js';
import {
  getNewsletterSecrets,
  getRemoteConfigValue,
  getRemoteConfigValueWithinMaxStaleAge,
  getAutologinPolicyConfig,
  getNewsletterTokenPolicyConfig,
} from './src/remoteConfigSecrets.js';
import { answerContractRequired } from './src/assistedApplicationAnswerConfirmation.js';
import { answerMemoryEnabled } from './src/assistedApplicationAnswerMemory.js';
import { handleChatbotInference } from './src/chatbotInference.js';
import { handleLinkedInCallback } from './src/linkedinAuthCallback.js';
import { handleJobAlertUnsubscribe } from './src/jobAlertUnsubscribe.js';
import { handleSavedJobsDigestUnsubscribe } from './src/savedJobsDigestUnsubscribe.js';
import { handleApplicationIntentReminderUnsubscribe } from './src/applicationIntentReminderUnsubscribe.js';
import { handleOutreachUnsubscribe } from './src/outreachUnsubscribe.js';
import { buildUnsubscribeForensics } from './src/lib/requestForensics.js';
// Separate statement, not merged into the line above:
// tests/unsubscribe-forensics.test.ts asserts that exact import verbatim, and
// its guard ("one helper, no drift" for the proxy chain) is worth more intact
// than the cosmetic tidiness of a single line.
import { buildConsentIpStamp } from './src/lib/requestForensics.js';
// The user-agent truncator, reused so the banner's server-written proof stores
// the UA exactly as the unsubscribe forensics do — one rule, one function.
import { truncateUserAgent } from './src/lib/requestForensics.js';
// Proof-of-possession gate + write plan for the consent-record endpoint
// (#5928, phase 1). Pure and separate so "may this caller deposit a consent,
// and what may it contain?" is testable without a signed token — see the
// module header for why `email_verified === true` is the whole point.
import {
  decideRecordConsent,
  planNewsletterConsentWrite,
  pickConsentProofFields,
} from './src/lib/newsletterRecordConsentAuth.js';
// Token verification for that endpoint. `getAuth().verifyIdToken` is the same
// path githubProxy/adminEmployerInsights use; the admin app is initialized by
// `ensureAdminApp()` (via getAdminDb below) before it is reached.
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
// The out-of-URL transport for address + credential (#5746). Every endpoint that
// used to read `req.method === 'GET' ? req.query : { ...req.query, ...req.body }`
// goes through resolveRequestParams instead — see that module for why the
// request log is the problem and why a header is the only shape that survives a
// GET from a mail client with no JavaScript.
import { resolveRequestParams } from './src/lib/privateRequestParams.js';
import { handleOutreachStopReply } from './src/outreachStopReply.js';
import { handleInboundBounceReport } from './src/inboundBounceReport.js';
import { shouldAttemptWelcome } from './src/lib/welcomeTriggerEligibility.js';
import { handleOutreachReplyTrack } from './src/outreachReplyTrack.js';
import { handleEmployerInsights } from './src/employerInsights.js';
import { handleRecaptchaVerification } from './src/recaptchaVerification.js';
import { servePublicConfig } from './src/publicConfig.js';
import { resolveHouseAdCreativeAssignment } from './src/houseAdCreativeAssignment.js';
import { getPublicTrafficCurrent, publicTrafficCacheSeconds } from './src/publicTrafficCurrent.js';
import { getPublicTrafficHistory } from './src/publicTrafficHistory.js';
import { handleGeminiGenerate } from './src/geminiGenerate.js';
import { handleGetExchangeRate } from './src/exchangeRate.js';
import { handleAdminGithub, handleCreateFeedbackIssue } from './src/githubProxy.js';
import { handleAdminJobsCrawlerConfig } from './src/adminJobsCrawlerConfig.js';
import { handleAdminEmployerInsights } from './src/adminEmployerInsights.js';
import { handleAdminAuditLog } from './src/adminAuditLog.js';
import { handleAdminRemoteConfig } from './src/adminRemoteConfig.js';
import { assertSiteAdmin } from './src/adminAuth.js';
import { handleAdminSendColdEmail } from './src/adminSendColdEmail.js';
import { sendEmailCascade, PROVIDERS, isProviderConfigured } from './src/emailCascade.js';
import { bridgeEmailCascadeCredentialsToEnv } from './src/remoteConfigSecrets.js';
import { handleManageJournalistRole } from './src/journalistRoleCore.js';
import { handleRedazioneAdmin } from './src/redazioneAdminCore.js';
import { handleAssistedApplicationAdmin } from './src/assistedApplicationAdminCore.js';
import { getAdminDb } from './src/newsletterResendWebhookCore.js';
import { handleCreatePublisherCheckout, handleAttachPublisherJob, handleStripeWebhook, handleCreateBillingPortal, handleArchivePublisherAd, handleRestorePublisherAd } from './src/stripePublisherCore.js';
import { handleCreateReaderCheckout, handleClaimReaderCheckout, handleCreateReaderBillingPortal } from './src/stripeReaderCore.js';
import {
  handleCreateConsultingCheckout,
  handleConsultingDetailsSubmitted,
  handleConsultingOrderPaid,
  runConsultingPaidNoticeSweep,
} from './src/consultingCore.js';
import { handleContactSubmission } from './src/contactSubmissionsCore.js';
import { handleCheckAssistedApplicationFit, handleCreateAssistedApplicationCheckout } from './src/assistedApplicationCheckout.js';
import { handlePreviewExternalPosting } from './src/assistedApplicationExternalPreview.js';
import { handleListMyAssistedApplications } from './src/assistedApplicationCandidateStatus.js';
import {
  handleAssistedApplicationSumUpWebhook,
  runAssistedApplicationSumUpReconciliation,
} from './src/assistedApplicationSumupWebhook.js';
import {
  handleCreateSumUpPaymentTestCheckout,
  handleGetSumUpPaymentTestStatus,
  handleSumUpPaymentTestWebhook,
  SUMUP_PAYMENT_TEST_ORIGINS,
} from './src/sumupPaymentTest.js';
import { recordApplicationIntent as handleRecordApplicationIntent } from './src/applicationIntentCore.js';
import {
  handleCreateApplicationConciergeCheckout,
  handleSyncApplicationConciergeMetaConsent,
  META_ADS_CONSENTS_COLLECTION,
} from './src/applicationConciergeCheckout.js';
import { APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION } from './src/applicationIntentPrivacy.js';
import { hasCurrentMetaAdsConsent, sendMetaCapiPurchase } from './src/metaConversionsApi.js';
import {
  handleApplicationConciergePaymentReminderUnsubscribe,
  runApplicationConciergePaymentReminderSweep,
} from './src/applicationConciergePaymentReminders.js';
import {
  handleApplicationConcierge,
  handleManageApplicationConcierge,
  expireApplicationConciergeServices,
} from './src/applicationConciergeCore.js';
import { sendCandidateProposalEmail, setCandidateProposalEmail, unsubscribeCandidateProposalEmail } from './src/candidateProposalEmail.js';
import { declineCandidateApplicationProposal, queueCandidateApplicationProposals } from './src/candidateApplicationProposals.js';
import { dispatchCandidateProposalRefreshBatch } from './src/candidateProposalRefreshDispatcher.js';
import { CANDIDATE_PROPOSAL_SCHEDULE, CANDIDATE_PROPOSAL_TIME_ZONE } from './src/candidateProposalDeliveryWindow.js';
import { importVerifiedProfileAnswers, updateConfirmedProfileAnswer } from './src/assistedApplicationAnswerEvidence.js';
import { authorizeProfileApplicationImport, backfillAuthorizedApplicationCv, importableApplicationCv, deleteCandidateApplicationProfile, deleteImportedProfileCv, downloadImportedProfileCv, hasProfileImportAuthorization, PROFILE_APPLICATION_IMPORT_VERSION, saveCandidateProfileFile } from './src/candidateProfileApplicationImport.js';
import { candidateLinksHash, saveCandidateLinksToProfile } from './src/assistedApplicationCandidateLinks.js';
import {
  deleteCandidateProfileCv,
  discardCandidateProfileCvUpload,
  enrichCandidateProfileFromCv,
  editCandidateCvFields,
  processCandidateProfileCvUpload,
  reuseCandidateProfileCvForAssistedApplication as copyProfileCvToAssistedApplication,
  refreshCandidateCvProfile as refreshCandidateCvProfileRecord,
} from './src/candidateCvProfile.js';
import {
  queueConciergeMatchesForCandidateAnswerUpdate,
  queueSubmittedConciergeLetterFeedback,
  shouldRunApplicationConciergeMatchingForServiceUpdate,
} from './src/applicationConciergeMatching.js';
import { inheritConciergeRenewalMaterials } from './src/applicationConciergeRenewalMaterials.js';
import { cleanupConciergeMaterialCopies } from './src/applicationConciergeMaterialCopy.js';
import { runConciergeAutoAcceptSweep } from './src/applicationConciergeAutoAccept.js';
import { isFreshConciergeProposalRefreshRequest, queueConciergeMatchingRefresh, runConciergeLifecycleSweep, runConciergeMatchingWithLease, runConciergeProposalRefresh } from './src/applicationConciergeLifecycle.js';
import { handleConciergeServiceWritten, shouldInheritConciergeRenewalMaterials, sweepConciergePaidNotifications } from './src/applicationConciergeNotifications.js';
import { purgeExpiredAssistedApplicationFiles } from './src/assistedApplicationRetention.js';
import {
  handleAssistedApplicationOrderWritten,
  runAssistedApplicationNotificationSweep,
} from './src/assistedApplicationNotifications.js';
import {
  handleResumeAssistedApplicationPayment,
  runAssistedApplicationPaymentRecoverySweep,
} from './src/assistedApplicationPaymentRecovery.js';
import {
  applyAutomationEvent,
  handleRunnerEvent,
  isAutomationEnabledFor,
  maybeStartAutomation,
  runAutomationSweep,
  postingClosureForOrder,
  startAutomation,
} from './src/assistedApplicationAutomation.js';
import { runAutomationEffect } from './src/assistedApplicationAutomationEffects.js';
import { orderWithSalaryEstimate } from './src/assistedApplicationJobCard.js';
import { handleAssistedApplicationReview, sendReviewResponse } from './src/assistedApplicationReview.js';
import { runFollowupSweep } from './src/assistedApplicationFollowupSweep.js';
import { STYLE_LINT_KEY, styleLintMode } from './src/assistedApplicationStyleLint.js';
import { runRendererCheck } from './src/assistedApplicationRendererCheck.js';
import { isNewlyProcessedInterviewInvite, prepareInterviewPack } from './src/assistedApplicationInterviewPrep.js';
import { handleAssistedApplicationEmailCv } from './src/assistedApplicationEmailCv.js';
import { processAssistedApplicationCandidateReply } from './src/assistedApplicationCandidateReply.js';
import { handleGetAssistedApplicationCvUrl } from './src/assistedApplicationCvUrl.js';
import { handleBilingualCvDownload } from './src/bilingualCvGeneration.js';
import {
  handleAssistedApplicationInbound,
  processAssistedApplicationInbound,
  forwardUnmatchedInbound,
  runAssistedApplicationInboundForwardSweep,
  readMailerooOutboundMessage,
} from './src/assistedApplicationInbound.js';
import { ensureOrderAlias } from './src/assistedApplicationAlias.js';
import { codexStructured } from './src/lib/codexStructured.js';
import { candidateSkillsProblem, distinctSkills } from './src/lib/candidateSkills.js';
import { checkAnswersWithAi } from './src/assistedApplicationAnswerCheck.js';
import {
  ASSISTED_APPLICATION_ANSWER_AI_RC_KEY,
  assistedApplicationAnswerAiEnabled,
} from './src/assistedApplicationAnswerCheckConfig.js';
import { sendEmailCascade as sendAssistedApplicationCascade } from './src/emailCascade.js';
import { ASSISTED_APPLICATION_STORAGE_BUCKET } from './src/assistedApplicationCvCheck.js';
import { getStorage as getAssistedApplicationStorage } from 'firebase-admin/storage';
import { resolveCvLink as resolveAssistedApplicationFileLink } from './src/publisherApplicationsCore.js';
import {
  handleCreateAssistedApplicationCardSetup,
  handleVerifyAssistedApplicationCardSetup,
} from './src/assistedApplicationCardSetup.js';
import { purgeExpiredApplicationIntents } from './src/applicationIntentRetention.js';
import {
  handleGetPermanentEmployers,
  listPermanentEmployerSignals,
  markPermanentEmployer as markPermanentEmployerCore,
  moderatePermanentEmployerSignal,
  readDirectEmployerChannelEnabled,
} from './src/permanentEmployerCore.js';
import { reapStalePendingPayments } from './src/publisherPendingReapCore.js';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import * as functionsV1 from 'firebase-functions/v1';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { reserveTrafficProviderRequest } from './src/trafficProviderMesh.js';
import {
  ASTRA_ROAD_EVENTS_FLAG,
  runAstraRoadEventsPoll,
  serveAstraRoadEvents,
} from './src/astraRoadEvents.js';
import {
  handleForwardApplication,
  handleGetApplicationCvUrl,
  purgeOldApplications,
} from './src/publisherApplicationsCore.js';
import { sendRenewalReminders } from './src/publisherRenewalCore.js';
import { handleVerifyPublisherDomain } from './src/publisherDomainVerifyCore.js';
import { enforceFreeTierCap } from './src/publisherFreeCapCore.js';
import { syncAuthAccountForSubscriber } from './src/newsletterSubscriberAuthSync.js';
import {
 hasRelevantNewsletterSubscriberFieldChange,
 WELCOME_TRIGGER_FIELDS,
 NEWSLETTER_AUTH_TRIGGER_FIELDS,
 JOB_ALERT_BACKFILL_TRIGGER_FIELDS,
} from './src/lib/newsletterSubscriberTriggerDiff.js';
import {
  cleanupUserDataForDeletedAccount,
  isAccountDeletedTombstone,
  writeApplicationIntentAccountDeletionBarrier,
} from './src/authAccountCleanup.js';
import { handleNewsletterSubscriberCreated } from './src/jobAlertBackfillTrigger.js';
import {
 signalTierChanged,
 getSignalTier,
 hasNewsletterSubscriberRecord,
} from './src/jobAlertBackfillCore.js';
import { resolveSubscriberLocale } from './src/lib/subscriberLocale.js';
import { handlePetitionSign } from './src/petitionSign.js';
import {
 acceptsGzip,
 getCachedPublicPlateAuctionSnapshotBody,
 getCachedPublicPlateAuctionSourceBody,
 refreshPlateAuctions as runPlateAuctionRefresh,
 resolvePublicPlateAuctionSourceKey,
} from './src/plateAuctions.js';
import { dispatchTrafficScheduler } from './src/trafficSchedulerDispatch.js';
import { ORCHESTRATOR_CLOUD_SCHEDULE, dispatchScheduledOrchestrator } from './src/orchestratorCronDispatch.js';
import {
 JOB_ALERT_PRIMARY_CLOUD_SCHEDULE,
 dispatchJobAlerts as dispatchJobAlertsWorkflow,
} from './src/jobAlertCronDispatch.js';
import {
 APPLICATION_READINESS_CLOUD_SCHEDULE,
 dispatchApplicationReadinessWorkflow,
} from './src/applicationReadinessDispatch.js';
import { GCP_COST_MONITOR_CLOUD_SCHEDULE, dispatchGcpCostMonitorWorkflow } from './src/gcpCostMonitorDispatch.js';
import { LOOP_CLOCK_CLOUD_SCHEDULE, dispatchLoopClock as runLoopClock } from './src/loopClockDispatch.js';
import { LOOP_CLOCK_GENERATION_PAUSED } from './src/loopClockCorpusPause.js';
import { CADENCE_CONTROLLER_CLOUD_SCHEDULE, dispatchCadenceController } from './src/cadenceControllerDispatch.js';
import { getRemoteConfig } from 'firebase-admin/remote-config';
import { handleGenerationSlotClaimRequest } from './src/generationSlotLedger.js';
import { handleDataPipelineLease } from './src/dataPipelineLease.js';
import {
 allowGenerationClaimRequest,
 GENERATION_SLOT_CLAIM_AUDIENCE,
 verifyGithubActionsIdToken,
} from './src/githubActionsOidc.js';

ensureAdminApp();

/**
 * The AI answer check is a server-side gate even though the flag is public:
 * the browser's allowlisted Remote Config value is only presentation state.
 * An absent, invalid or unreadable value keeps the local default OFF.
 */
async function checkAssistedApplicationAnswers(input) {
  let configured = '';
  try {
    configured = await getRemoteConfigValue(ASSISTED_APPLICATION_ANSWER_AI_RC_KEY);
  } catch (error) {
    console.warn('[assistedApplicationReview] answer-check flag unavailable, keeping it disabled:', error instanceof Error ? error.message : String(error));
  }
  if (!assistedApplicationAnswerAiEnabled(configured)) {
    return { ok: true, fields: {}, checkedBy: 'disabled' };
  }
  return checkAnswersWithAi({
    ...input,
    // The existing structured router selects Codex Luna Max by default
    // (CODEX_FALLBACK_MODEL may override it through Remote Config).
    codex: (request) => codexStructured(request),
  });
}

// Narrow, authenticated fetch relay for the two job sources that reject
// datacenter egress. Cloud Run IAM rejects unauthenticated callers before the
// container starts; the workflow-side OIDC token remains a second factor in
// the handler. No source headers supplied by the caller are forwarded upstream.
// One instance, concurrency 4 (was 1): the Workday fallback (#20279) is called
// by several crawler groups at once. The per-host limiter and the daily ledgers
// live in this process's memory, so scaling out would multiply the existing
// 300/h, 1 req/s per host and 400/day contract (#19723); concurrency keeps them
// shared. The limiter checks are synchronous, so concurrent requests cannot
// overshoot them.
// Service account the GitHub runners impersonate through WIF
// (scripts/generate-crawler-group-workflows.mjs SOURCE_RELAY_SERVICE_ACCOUNT).
// A bare 'private' makes every deploy reset the Cloud Run IAM policy to empty,
// so the runners got 403 (#20279): the invoker binding must be declared here.
// Not exported on purpose: the deploy script accepts only trigger exports.
const SOURCE_RELAY_INVOKER_SERVICE_ACCOUNTS = [
  'jobs-source-relay-ci@frontaliere-ticino.iam.gserviceaccount.com',
  SOURCE_RELAY_GCP_INVOKER_SERVICE_ACCOUNT,
];
const jobsSourceRelayHandler = createJobsSourceRelayHandler({
  getRunGrant: async ({ collection, grantId }) => {
    const snapshot = await getAdminDb().collection(collection).doc(grantId).get();
    return snapshot.exists ? snapshot.data() : null;
  },
});
export const jobsSourceRelay = onRequest(
  {
    invoker: SOURCE_RELAY_INVOKER_SERVICE_ACCOUNTS,
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 15,
    minInstances: 0,
    maxInstances: 1,
    concurrency: 4,
    cors: false,
  },
  jobsSourceRelayHandler,
);

/**
 * Authenticated petition signature endpoint.
 * POST { petitionId, locale, sourcePath } with a Firebase ID token.
 * The signature is accepted only when the same verified account has an active,
 * consent-backed newsletter record. The endpoint never returns the total count.
 */
export const signStabioDossoPetition = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
  let token = null;
  try {
   const header = req.get('Authorization') || req.get('authorization') || '';
   const match = header.match(/^Bearer\s+(.+)$/i);
   if (match) token = await getAuth().verifyIdToken(match[1]);
  } catch {
   token = null;
  }

  try {
   const result = await handlePetitionSign({
    method: req.method,
    token,
    petitionId: req.body?.petitionId,
    locale: req.body?.locale,
    sourcePath: req.body?.sourcePath,
   });
   res.status(result.status).json(result.body);
  } catch (error) {
   console.error('[signStabioDossoPetition] Error:', error instanceof Error ? error.message : String(error));
   res.status(500).json({ success: false, error: 'internal_error' });
  }
 },
);

// Compatibility text-generation endpoint (feedback "AI optimize", newsletter preview).
// Keeps provider credentials server-side; the implementation uses Codex Luna Max.
export const geminiGenerate = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 60,
 cors: true,
 },
 async (req, res) => {
 try {
 const { status, body } = await handleGeminiGenerate(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[geminiGenerate]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Live CHF/EUR rate (keeps TWELVEDATA_API_KEY server-side) and the writer of the
// shared cached rate. Few instances, so simultaneous callers mostly share one
// provider call (functions/src/exchangeRate.js).
export const getExchangeRate = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 15,
 maxInstances: 2,
 cors: true,
 },
 async (req, res) => {
 try {
 const { status, body } = await handleGetExchangeRate(req);
 res.set('Cache-Control', 'public, max-age=300, s-maxage=300');
 res.status(status).json(body);
 } catch (error) {
 console.error('[getExchangeRate]', error instanceof Error ? error.message : String(error));
 res.status(200).json({ ok: false, rate: null, error: 'internal_error' });
 }
 },
);

// Public feedback → GitHub issue (reCAPTCHA-gated). Keeps the repo PAT
// server-side instead of shipping it to every browser via the feedback form.
export const createFeedbackIssue = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 try {
 const { status, body } = await handleCreateFeedbackIssue(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[createFeedbackIssue]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Admin-only allowlisted GitHub proxy. The PAT is read and used only inside
// the function runtime; the browser sends a Firebase ID token instead.
export const adminGithub = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 60,
    cors: true,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleAdminGithub(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[adminGithub]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Admin-only Firestore-backed crawler configuration.
export const adminJobsCrawlerConfig = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 60,
    cors: true,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleAdminJobsCrawlerConfig(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[adminJobsCrawlerConfig]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Admin-only employer traffic insights list. Returns the lean per-company
// totals + the tokenized "open as company" stats-proof URL for every
// employer_insights doc, gated by the admin's Firebase ID token (same
// site-admin identity gate). Powers the dashboard's "Insights
// Aziende" section. The private per-company data never reaches non-admins.
export const adminEmployerInsights = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: true,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleAdminEmployerInsights(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[adminEmployerInsights]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// adminSendColdEmail — admin-gated web-UI cold-email sender. POST { companyKey,
// touch, force? } with the admin's Firebase ID token. Enforces verified-email,
// suppression and dedup server-side, sends through the Maileroo-first cascade
// (one-click List-Unsubscribe header), and logs the send to
// employer_outreach_sends so the dashboard tracks it. The send body is the
// shared buildSequence (byte-identical to the preview).
export const adminSendColdEmail = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: true,
  },
  async (req, res) => {
    try {
      if (req.method !== 'POST') {
        res.status(405).json({ ok: false, error: 'method_not_allowed' });
        return;
      }
      const auth = await assertSiteAdmin(req);
      if (!auth.ok) {
        res.status(auth.status).json({ ok: false, error: auth.error });
        return;
      }
      const { newsletterSecret } = await getNewsletterSecrets();
      // Cascade-routed (2026-07-16, was a direct provider client) — pacing +
      // fallback if the priority provider is exhausted. Cloud Functions source secrets
      // async via Remote Config; the cascade reads sync process.env.*, so the
      // bridge must run first.
      await bridgeEmailCascadeCredentialsToEnv();
      if (!PROVIDERS.some((p) => isProviderConfigured(p.id))) {
        res.status(503).json({ ok: false, error: 'resend_key_missing' });
        return;
      }
      // handleAdminSendColdEmail's pending-marker rollback requires sendEmail
      // to THROW on failure (sendEmailCascade itself never throws — it
      // returns { sent, failed }), so that contract is preserved here.
      const sendEmail = async ({ from, to, subject, text, html, unsubUrl }) => {
        const { sent, failed } = await sendEmailCascade([{
          payload: {
            from,
            to,
            subject,
            text,
            html,
            headers: {
              'List-Unsubscribe': `<${unsubUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          },
          recipient: { email: to },
          meta: {},
        }]);
        if (failed.length > 0) throw new Error(failed[0].error || 'send_error');
        return { messageId: sent[0]?.messageId || '', provider: sent[0]?.provider || 'unknown' };
      };
      const body = req.body || {};
      const { status, body: out } = await handleAdminSendColdEmail({
        companyKey: body.companyKey,
        touch: body.touch,
        force: Boolean(body.force),
        secret: newsletterSecret,
        db: getAdminDb(),
        auditAuth: auth,
        auditDb: getAdminDb(),
        sendEmail,
      });
      res.status(status).json(out);
    } catch (error) {
      console.error('[adminSendColdEmail]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Admin-only, read-only audit feed. The function caps every page at 50 entries
// and never returns CV/email bodies or Remote Config secrets.
export const adminAuditLog = onRequest(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 30, cors: true },
  async (req, res) => {
    try {
      const { status, body } = await handleAdminAuditLog(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[adminAuditLog]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Admin-only, server-side Remote Config view. Secret-looking parameters are
// reduced to their name and a fixed hidden-value label before serialization.
export const adminRemoteConfig = onRequest(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 30, cors: true },
  async (req, res) => {
    try {
      const { status, body } = await handleAdminRemoteConfig(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[adminRemoteConfig]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Admin-only journalist-role management: GET lists every `journalists/{uid}`
// doc; POST { action: 'grant'|'revoke', email } resolves the Firebase Auth
// user by email and flips their role doc, gated by the same admin allowlist
// as adminEmployerInsights/adminSendColdEmail. The role doc is the sole
// source of truth for the gated publish dashboard (client can only read its
// own doc — see firestore.rules — every write goes through here).
export const manageJournalistRole = onRequest(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 30, cors: true },
  async (req, res) => {
    try {
      const { status, body } = await handleManageJournalistRole(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[manageJournalistRole]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Superadmin editorial view + persona-profile/reassignment editor. See
// functions/src/redazioneAdminCore.js for the two override collections and
// why journalist-article reassignment is intentionally out of scope here.
export const manageRedazioneAdmin = onRequest(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 30, cors: true },
  async (req, res) => {
    try {
      const { status, body } = await handleRedazioneAdmin(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[manageRedazioneAdmin]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Owner-only operational queue for paid assisted applications. The endpoint
// returns signed CV links, exposes a read-only candidate status preview, and
// performs every status/refund mutation server-side; `firestore.rules` keeps
// the candidate-facing collection non-listable.
export const manageAssistedApplicationAdmin = onRequest(
  // 1GiB and 300 s, as assistedApplicationReview: the owner's edit of the letter
  // compiles it with Typst here, and a process killed for memory cannot fall
  // back to the standard-font writer as a failed compile does. A CV of 20 MB
  // arrives in base64 in the request.
  { region: 'europe-west6', memory: '1GiB', timeoutSeconds: 300, cors: true },
  async (req, res) => {
    try {
      const { status, body } = await handleAssistedApplicationAdmin(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[manageAssistedApplicationAdmin]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Candidate-safe list of the signed-in user's paid assisted applications.
export const myAssistedApplications = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleListMyAssistedApplications(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[myAssistedApplications]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Browser-safe Remote Config: returns ONLY the allowlisted client params
// (see functions/src/publicConfig.js) so the full RC template — with all server
// secrets — never reaches the browser. The production Cloudflare Worker routes
// /api/public-config/ here and caches successful responses for five minutes.
// Failures are marked no-store so the edge does not cache the fail-open value.
export const getPublicConfig = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 servePublicConfig,
);

// Evaluates creative assignment against Firebase's server Remote Config
// template. The browser receives only this allowlisted result, never the
// server template or its unrelated configuration values.
export const getHouseAdCreativeAssignment = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 10,
 cors: ['https://frontaliereticino.ch'],
 },
 async (req, res) => {
  res.set({
   'Cache-Control': 'no-store, max-age=0',
   'X-Content-Type-Options': 'nosniff',
  });
  if (req.method !== 'POST') {
   res.set('Allow', 'POST');
   res.status(405).json({ error: 'method_not_allowed' });
   return;
  }

  const assignment = await resolveHouseAdCreativeAssignment(req.body?.randomizationId);
  res.status(200).json(assignment);
 },
);

/** Public channel status and sanitized list of employers accepting spontaneous applications. */
export const getPermanentEmployers = onRequest(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 30, cors: true },
  handleGetPermanentEmployers,
);

/** Candidate signal for a spontaneous-application employer. No candidate PII is accepted. */
export const markPermanentEmployer = onCall(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 30, enforceAppCheck: true },
  async (request) => {
    try {
      if (!(await readDirectEmployerChannelEnabled())) return { ok: false, error: 'channel_disabled' };
      return await markPermanentEmployerCore({ data: request.data || {} });
    } catch (error) {
      console.error('[markPermanentEmployer]', error instanceof Error ? error.message : String(error));
      throw new HttpsError('internal', 'signal_failed');
    }
  },
);

/** Admin moderation queue for permanent-employer signals. */
export const adminPermanentEmployerSignals = onRequest(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 30, cors: true },
  async (req, res) => {
    try {
      const auth = await assertSiteAdmin(req);
      if (!auth.ok) {
        res.status(auth.status).json({ ok: false, error: auth.error });
        return;
      }
      if (req.method === 'GET') {
        const status = req.query?.status || 'pending_moderation';
        const cursor = req.query?.cursor || '';
        const page = await listPermanentEmployerSignals({ status, cursor });
        res.status(200).json({ ok: true, signals: page.items, nextPageToken: page.nextPageToken });
        return;
      }
      if (req.method === 'POST') {
        const body = req.body || {};
        const result = await moderatePermanentEmployerSignal({ id: body.id, action: body.action });
        res.status(result.ok ? 200 : 400).json(result);
        return;
      }
      res.status(405).json({ ok: false, error: 'method_not_allowed' });
    } catch (error) {
      console.error('[adminPermanentEmployerSignals]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'moderation_failed' });
    }
  },
);

// Public border traffic snapshot. Reads through Admin SDK so the static
// hydration asset never needs a Firestore REST URL with an embedded API key.
export const getTrafficCurrent = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (_req, res) => {
 try {
 const snapshot = await getPublicTrafficCurrent();
 const maxAge = publicTrafficCacheSeconds(snapshot);
 res.set('Cache-Control', `public, max-age=${maxAge}, s-maxage=${maxAge}, must-revalidate`);
 res.status(200).json(snapshot);
 } catch (error) {
 console.error('[getTrafficCurrent]', error instanceof Error ? error.message : String(error));
 // A non-2xx response is essential: the client then keeps the pre-rendered
 // values instead of treating an empty 200 snapshot as authoritative.
 res.status(503).json({ documents: [], error: 'traffic_snapshot_unavailable' });
 }
 },
);

// One full ASTRA producer. It remains inert until the coordinator enables the
// Remote Config gate after the private snapshot is seeded by the legacy run.
export const collectAstraRoadEvents = onSchedule(
  {
    region: 'europe-west6',
    schedule: 'every 10 minutes',
    timeZone: 'Europe/Zurich',
    memory: '512MiB',
    timeoutSeconds: 180,
    maxInstances: 1,
  },
  async () => {
    let enabled;
    let token;
    try {
      enabled = await getRemoteConfigValueWithinMaxStaleAge(ASTRA_ROAD_EVENTS_FLAG);
      if (enabled !== 'true') return;
      token = await getRemoteConfigValueWithinMaxStaleAge('OPENTRANSPORTDATA_ASTRA_SITUATION_TOKEN');
    } catch {
      console.warn('[collectAstraRoadEvents] Remote Config unavailable; poll skipped');
      return;
    }
    const result = await runAstraRoadEventsPoll({
      enabled: enabled === 'true',
      token,
      db: getAdminDb(),
      reserve: reserveTrafficProviderRequest,
    });
    if (!['stored', 'refreshed'].includes(result.status)) {
      console.warn('[collectAstraRoadEvents] poll skipped', result.status, result.reason ?? '');
    }
  },
);

// The public route returns only the verified A2/A13 projection. Raw DATEX XML
// and the private cross-canton snapshot remain in Firestore behind Admin SDK.
export const getAstraRoadEvents = onRequest(
  {
    region: 'europe-west6',
    memory: '512MiB',
    timeoutSeconds: 30,
    cors: ['https://frontaliereticino.ch'],
  },
  async (req, res) => serveAstraRoadEvents(req, res, { db: getAdminDb() }),
);

// Public traffic history aggregate. The browser must not issue six 500-row
// Firestore queries per visit; the function keeps the same sample and serves
// the derived day/hour averages from a warm six-hour cache.
export const getTrafficHistory = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'GET') {
  res.status(405).json({ error: 'method_not_allowed' });
  return;
 }
 try {
  const snapshot = await getPublicTrafficHistory();
  res.set('Cache-Control', 'public, max-age=21600, s-maxage=21600');
  res.status(200).json(snapshot);
 } catch (error) {
  console.error('[getTrafficHistory]', error instanceof Error ? error.message : String(error));
  res.status(503).json({ history: {}, error: 'traffic_history_unavailable' });
 }
 },
);

// Public plate-auction snapshot. Firestore stays server-only; the response is
// allow-listed in plateAuctions.js and deliberately excludes bidder/winner
// identities from eCari sources. The full body is loaded at most once per 5
// minutes per instance from the object each refreshPlateAuctions run publishes
// to Cloud Storage; source-scoped relay requests use only that source's rows,
// so a cold relay does not rebuild ~22'700 Firestore reads to recover FR/TI/SZ.
// Clients that accept gzip get the copy compressed once per build.
export const getPlateAuctions = onRequest(
 {
 region: 'europe-west6',
 memory: '1GiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'GET') {
 res.status(405).json({ error: 'method_not_allowed' });
 return;
 }
 try {
 const requestedSource = req.query?.source;
 const sourceKey = requestedSource === undefined
  ? null
  : resolvePublicPlateAuctionSourceKey(requestedSource);
 if (requestedSource !== undefined && !sourceKey) {
  res.status(400).json({ error: 'invalid_plate_auction_source' });
  return;
 }
 const { body, gzip } = sourceKey
  ? await getCachedPublicPlateAuctionSourceBody({
    sourceKey,
    // The static collector adds a unique `fresh` value after a direct-source
    // failure. Honour it inside the function too: the query string bypasses
    // an intermediary HTTP cache, but cannot otherwise invalidate this
    // instance's five-minute source snapshot cache.
    bypassCache: req.query?.fresh !== undefined,
  })
  : await getCachedPublicPlateAuctionSnapshotBody();
 res.set('Cache-Control', 'public, max-age=300, s-maxage=300');
 res.vary('Accept-Encoding');
 if (acceptsGzip(req.get('accept-encoding'))) {
 res.set('Content-Encoding', 'gzip');
 res.type('application/json').status(200).send(gzip);
 } else {
 res.type('application/json').status(200).send(body);
 }
 } catch (error) {
 console.error('[getPlateAuctions]', error instanceof Error ? error.message : String(error));
 res.status(503).json({ schema: 1, auctions: [], sources: {}, error: 'plate_auction_snapshot_unavailable' });
 }
 },
);

export const newsletterResendWebhook = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 60,
 cors: false,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ ok: false, error: 'method_not_allowed' });
 return;
 }

 const payload = Buffer.isBuffer(req.rawBody)
 ? req.rawBody.toString('utf8')
 : typeof req.rawBody === 'string'
 ? req.rawBody
 : JSON.stringify(req.body || {});

 try {
 const { resendWebhookSecret } = await getNewsletterSecrets();
 const result = await handleResendWebhookRequest({
 payload,
 headers: req.headers,
 webhookSecret: resendWebhookSecret,
 });
 console.log(`[resendWebhook] ${result?.type || 'unknown'} → ${result?.handled ? 'handled' : (result?.reason || 'skipped')} for ${result?.email || '?'}`);
 res.status(200).json({ ok: true, result });
 } catch (error) {
 const message = error instanceof Error ? error.message : String(error || 'unknown_error');
 const status = /signature|svix|webhook/i.test(message) ? 401 : 500;
 console.error('[newsletterResendWebhook] Error:', message);
 res.status(status).json({ ok: false, error: message });
 }
 },
);

// Mailgun delivery event webhooks
export const newsletterMailgunWebhook = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 60,
 cors: false,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ ok: false, error: 'method_not_allowed' });
 return;
 }

 try {
 const signingKey = await getRemoteConfigValue('MAILGUN_WEBHOOK_SIGNING_KEY');
 const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
 const result = await handleMailgunWebhookRequest({ body, signingKey });
 res.status(200).json({ ok: true, result });
 } catch (error) {
 const message = error instanceof Error ? error.message : String(error || 'unknown_error');
 const status = /signature/i.test(message) ? 401 : 500;
 console.error('[newsletterMailgunWebhook] Error:', message);
 res.status(status).json({ ok: false, error: message });
 }
 },
);

// Mailjet delivery event webhooks
export const newsletterMailjetWebhook = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 60,
 cors: false,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ ok: false, error: 'method_not_allowed' });
 return;
 }

 try {
 const webhookSecret = await getRemoteConfigValue('MAILJET_SECRET_KEY');
 const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
 const result = await handleMailjetWebhookRequest({
 body,
 query: req.query,
 webhookSecret,
 });
 res.status(200).json({ ok: true, result });
 } catch (error) {
 const message = error instanceof Error ? error.message : String(error || 'unknown_error');
 const status = /secret/i.test(message) ? 401 : 500;
 console.error('[newsletterMailjetWebhook] Error:', message);
 res.status(status).json({ ok: false, error: message });
 }
 },
);

// Mailtrap delivery event webhooks
export const newsletterMailtrapWebhook = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 60,
 cors: false,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ ok: false, error: 'method_not_allowed' });
 return;
 }

 try {
 const webhookSecret = await getRemoteConfigValue('MAILTRAP_WEBHOOK_SECRET');
 const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
 const result = await handleMailtrapWebhookRequest({
 body,
 query: req.query,
 webhookSecret,
 });
 res.status(200).json({ ok: true, result });
 } catch (error) {
 const message = error instanceof Error ? error.message : String(error || 'unknown_error');
 const status = /secret/i.test(message) ? 401 : 500;
 console.error('[newsletterMailtrapWebhook] Error:', message);
 res.status(status).json({ ok: false, error: message });
 }
 },
);

// Maileroo delivery event webhooks
export const newsletterMailerooWebhook = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 60,
 cors: false,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ ok: false, error: 'method_not_allowed' });
 return;
 }

 const payload = Buffer.isBuffer(req.rawBody)
 ? req.rawBody.toString('utf8')
 : typeof req.rawBody === 'string'
 ? req.rawBody
 : JSON.stringify(req.body || {});

 try {
 const signingSecret = await getRemoteConfigValue('MAILEROO_WEBHOOK_SECRET');
 const result = await handleMailerooWebhookRequest({
 payload,
 headers: req.headers,
 signingSecret,
 });
 res.status(200).json({ ok: true, result });
 } catch (error) {
 const message = error instanceof Error ? error.message : String(error || 'unknown_error');
 const status = /signature/i.test(message) ? 401 : 500;
 console.error('[newsletterMailerooWebhook] Error:', message);
 res.status(status).json({ ok: false, error: message });
 }
 },
);

export const newsletterManageSubscription = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'GET' && req.method !== 'POST') {
 res.status(405).send('Method not allowed');
 return;
 }

 // Query + body exactly as before, plus the private-params header the Cloudflare
 // Worker uses to keep `email`/`token`/`ac`/`ne` out of `httpRequest.requestUrl`
 // (#5746). Passing `res` is what stamps the acknowledgement the Worker reads to
 // decide whether it still has to replay the legacy full-URL request.
 const params = resolveRequestParams(req, res);
 const action = String(params.action || '').trim().toLowerCase();
 const email = String(params.email || '').trim().toLowerCase();
 const token = String(params.token || '').trim();
 const mode = String(params.mode || '').trim().toLowerCase();
 const assistedApplicationOrderId = String(params.assisted_application_order_id || '').trim();
 const applicationConciergeServiceId = String(params.application_concierge_service_id || '').trim();
 const format = String(params.format || '').trim().toLowerCase();
 const enabled = params.enabled;
 const subscribed = params.subscribed;
 const alertId = params.alert_id;
 const keywords = params.keywords;
 const locations = params.locations;
 const sectors = params.sectors;
 const frequency = params.frequency;
 const frequencyOverride = params.frequency_override;
 const active = params.active;
 // Same inert-field class as the CompanyAlert pin below (#5012):
 // handleSubscriptionManagement has accepted `paused` since the #4298
 // follow-up and services/newsletterSubscribers.ts's updateJobAlert has been
 // sending `paused=…` on the query string, but this entrypoint never read it —
 // so every pause/resume from /preferenze-newsletter/ was silently dropped.
 const paused = params.paused;
 // Pinned scope (#5012): CompanyAlert subscriptions created/managed from the
 // /preferenze-newsletter/ token link.
 const specificCompanyKey = params.specific_company_key;
 const specificJobId = params.specific_job_id;
 // Daily-brief cadence pinned by the reader (#5415 §3.7).
 const dailyBriefFrequency = params.daily_brief_frequency;
 // Third-party advertising, on or off (#5759). Read here for the same reason
 // `paused` had to be: a parameter the SPA sends and this entrypoint never
 // forwards is a control that silently does nothing, which is worse than an
 // absent one because the UI reports success.
 const advertisingEnabled = params.advertising_enabled;

 try {
 const [{ newsletterSecret }, autologinPolicyEnv, tokenPolicyEnv] = await Promise.all([
 // NO catch on this one, and it is the deliberate half of the pair below.
 // A POLICY has a good default; a SECRET does not. Degrading this read to
 // `{}` would hand the verifier an empty secret, every credential would fail
 // to verify, and somebody trying to leave would be told "Link non valido" —
 // a lie, and precisely the message the LPD art. 25/32 complaint behind this
 // wave was about. A 500 says "try again", which is both true and
 // recoverable. Keeping the hard failure here is the safer answer, not the
 // lazier one.
 getNewsletterSecrets(),
 // The `ac` lifetime policy (#5685). All three reads share the same 5-minute
 // Remote Config template cache, so they add no round-trip in the warm
 // path — and they are what makes the expiry switchable (and revertible)
 // without redeploying this function.
 //
 // Catches to today's behaviour: an absent policy is what
 // resolveAutologinPolicy already reads as the pre-#5685 never-expiring
 // legacy code, so an unreadable Remote Config degrades to the widest, most
 // permissive grading rather than taking the whole endpoint down with it.
 getAutologinPolicyConfig().catch((err) => {
 console.warn('[newsletterManageSubscription] autologin policy read failed, using defaults:', err?.message || err);
 return {};
 }),
 // The `token` scope/lifetime policy (#5704), same cache and same purpose:
 // the confirm window and the end of the legacy compatibility phase are a
 // Remote Config edit, not a deploy. Absent parameters mean the built-in
 // defaults — legacy still accepted, confirm tokens valid for the 7 days the
 // confirmation email promises in four languages.
 //
 // Catches for the same reason as the policy above: an unreadable Remote
 // Config must not become the reason somebody cannot unsubscribe. Without it
 // a transient RC blip rejects the whole Promise.all and this endpoint
 // answers 500 to every action, the exit included — a new failure mode
 // introduced by a read that has a perfectly good default. `{}` resolves to
 // exactly those defaults.
 getNewsletterTokenPolicyConfig().catch((err) => {
 console.warn('[newsletterManageSubscription] token policy read failed, using defaults:', err?.message || err);
 return {};
 }),
 ]);
 const result = await handleSubscriptionManagement({
 action,
 email,
 token,
 mode,
 secret: newsletterSecret,
 // The verb as a GATE, not as attribution (#5711): `resubscribe` and the
 // re-opt-in half of `toggle_newsletter_subscription` require a POST, so a
 // link-following scanner cannot put somebody back on a list they left.
 // Unsubscribe is untouched — the RFC 8058 one-click POST and the plain
 // footer GET both still opt out on the first request.
 //
 // Composes with the credential gate #5685 threads in just below rather than
 // replacing it: that one says WHICH credential may re-subscribe (a live
 // session, never a stale `ac`), this one says HOW the request must arrive.
 // A scanner holding a perfectly valid credential still cannot use it, and a
 // human with an expired one still cannot re-subscribe by pressing harder.
 method: req.method,
 autologinPolicy: resolveAutologinPolicy(autologinPolicyEnv),
 // Which action each token may perform, and for how long (#5704). Threaded
 // for the same reason as the line above: this runtime has no
 // NEWSLETTER_TOKEN_* in process.env, so a handler left to read the
 // environment would see the defaults and no Remote Config rollback would
 // ever reach it.
 tokenPolicy: resolveNewsletterTokenPolicy(tokenPolicyEnv),
 enabled,
 subscribed,
 alertId,
 keywords,
 locations,
 sectors,
 frequency,
 frequencyOverride,
 active,
 paused,
 specificCompanyKey,
 specificJobId,
 dailyBriefFrequency,
 advertisingEnabled,
 assistedApplicationOrderId,
 applicationConciergeServiceId,
 // Attribution for the unsubscribe write only — read nothing, gate nothing.
 // The RFC 8058 one-click POST and the plain footer GET behave identically
 // to before; the stored verb is what tells them apart afterwards.
 forensics: buildUnsubscribeForensics(req),
 });

 // Creating a job alert is a genuine consent event (#5718): this route never
 // passes through captureNewsletterSubscriber, so it was the only signup path
 // with no server-side moment to attribute an IP to consent. Stamped only
 // after a real create (status 200) — an invalid/expired token means no alert
 // was actually created, so there is no consent to attribute here. Same
 // non-overwrite/non-create/non-throw contract as stampConsentIp's other
 // two callers above.
 if (action === 'create_alert' && result.status === 200 && !specificCompanyKey) {
  await stampConsentIp(req, email);
 }

 // exchange_auth_code always returns JSON (no HTML page)
 if (result.json) {
 res.status(result.status).type('json').json(result.json);
 } else if (format === 'json') {
 const jsonBody = { success: result.status === 200 };
 if (result.authToken) jsonBody.authToken = result.authToken;
 if (result.alreadyConfirmed != null) jsonBody.alreadyConfirmed = result.alreadyConfirmed;
 if (result.companyFollowFollowup) jsonBody.companyFollowFollowup = result.companyFollowFollowup;
 if (result.companyFollowFulfilled) jsonBody.companyFollowFulfilled = result.companyFollowFulfilled;
 if (result.loginOnly != null) jsonBody.loginOnly = result.loginOnly;
 res.status(result.status).type('json').json(jsonBody);
 } else {
 res.status(result.status).type('html').send(result.html);
 }
 } catch (error) {
 console.error('[newsletterManageSubscription] Error:', error);
 res.status(500).type('html').send('<h1>Errore interno</h1><p>Riprova più tardi.</p>');
 }
 },
);

/**
 * Stamp `consent_ip` on a subscriber that does not have one yet (#5676).
 *
 * Called from the two endpoints every NEW subscriber reaches on the way out of
 * signup. See `buildConsentIpStamp` in src/lib/requestForensics.js for why the
 * IP is captured here rather than in the browser write, and why it is stored
 * truncated.
 *
 * Three refusals, all deliberate:
 *  - NEVER OVERWRITES. The first recorded address is the one that belongs to
 *    the consent; a later call must not replace it with the network of
 *    whatever happened most recently.
 *  - NEVER CREATES the document. If there is no subscriber, there was no
 *    consent here to attribute an address to.
 *  - NEVER THROWS. These endpoints are funnel-critical — the welcome email is
 *    the only touchpoint ~82% of signups get — and an evidence field must not
 *    be able to cost somebody their subscription.
 */
async function stampConsentIp(req, email) {
  try {
    const stamp = buildConsentIpStamp(req, new Date().toISOString());
    if (!stamp) return;
    const ref = getAdminDb().collection('newsletter_subscribers').doc(email);
    const snap = await ref.get();
    if (!snap.exists) return;
    // Company-follow consent is intentionally purpose-scoped and stores no
    // network/user-agent evidence. The click itself remains the proof; this
    // helper must not add newsletter PII to that purpose.
    if (snap.data()?.consent_purpose === 'companyFollow') return;
    const existing = snap.data()?.consent_ip;
    if (typeof existing === 'string' && existing.trim()) return;
    await ref.set(stamp, { merge: true });
  } catch (error) {
    console.warn('[stampConsentIp] non-blocking failure:', error?.message || error);
  }
}

// FRO-24: Send newsletter confirmation email (HTTP endpoint)
export const newsletterSendConfirmation = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ success: false, error: 'method_not_allowed' });
 return;
 }

 const email = String(req.body?.email || '').trim().toLowerCase();
 const locale = String(req.body?.locale || 'it').trim();
 const sourcePath = String(req.body?.sourcePath || '/').trim();
 const purpose = req.body?.purpose === 'login'
   ? 'login'
   : (req.body?.purpose === 'resubscribe' ? 'resubscribe' : 'confirm');

 if (!email || !email.includes('@')) {
 res.status(400).json({ success: false, error: 'invalid_email' });
 return;
 }

 // `purpose === 'login'` is an autologin link requested FOR AN EXISTING
 // subscriber (SaveSignInPromptModal / CompanyFollowButton call it when the
 // upsert reports `existed`). Stamping there would attach today's network to
 // a consent given months ago and dress a login up as an opt-in — the exact
 // fabrication this field exists to avoid. The two DOI purposes are stamped
 // only after the send gate accepts them below.
 try {
 const { newsletterSecret } = await getNewsletterSecrets();
 const result = await sendNewsletterConfirmationEmail({
 email,
 locale,
 sourcePath,
 secret: newsletterSecret,
 purpose,
 });
 // Stamp the network only after the server has accepted a real DOI request.
 // A public endpoint must not let somebody POST an existing address and alter
 // its consent evidence when the request is refused as already confirmed,
 // opted out, expired, or otherwise ineligible. `resubscribe` is also a real
 // DOI request, just one that deliberately renews a prior opt-out.
 if (result.success && (purpose === 'confirm' || purpose === 'resubscribe')) {
 await stampConsentIp(req, email);
 }
 res.status(result.success ? 200 : 400).json(result);
 } catch (error) {
 console.error('[newsletterSendConfirmation] Error:', error);
 res.status(500).json({ success: false, error: 'internal_error' });
 }
 },
);

// Post-signup welcome email (mirrors newsletterSendConfirmation).
// FUNNEL-CRITICAL: this is the welcome touchpoint for explicitly pre-confirmed
// contextual gates (plus legacy pre-confirmed rows). Generic authentication,
// Google One Tap and social sign-in no longer write newsletter state by
// themselves; the `confirm` action in newsletterSubscriptionManagement.js
// covers the double-opt-in path. Called from
// services/newsletterSubscribers.ts:upsertNewsletterSubscriber. If this endpoint
// breaks, most new subscribers silently receive no welcome email at all.
/**
 * welcomeOnConfirmation — manda la welcome dal lato SERVER, nell'istante in cui
 * la conferma compare sul documento dell'iscritto.
 *
 * Finora quell'invio partiva da una `fetch` fire-and-forget del browser
 * (services/newsletterSubscribers.ts → requestWelcomeEmail), e un canale che
 * dipende dalla pagina viva perde i casi in cui la pagina non lo è. Misurato il
 * 2026-08-21 sugli iscritti creati dal 29-07: 99,4% di welcome sul canale
 * Google, 95,0% sugli altri, **57,1% su LinkedIn** — 111 persone, su un flusso
 * OAuth dove il browser sta seguendo un redirect. Il loro benvenuto arrivava
 * dallo step 0 del drip, 13-27h dopo.
 *
 * Il predicato (functions/src/lib/welcomeTriggerEligibility.js) esce in tre
 * righe sul traffico che non c'entra — il documento viene riscritto da ogni
 * evento dei webhook di consegna — e agisce SOLO sulla scrittura che porta la
 * conferma, mai su una vecchia: nessun ripescaggio a sorpresa, nessun ciclo.
 *
 * L'invio vero resta sendNewsletterWelcomeEmail, coi suoi controlli operativi
 * (finestra 48h, soppressioni, kill switch RC) e il claim idempotente
 * che rende impossibile il doppio invio se anche il browser ce la fa.
 * `trigger: 'firestore_trigger'` lascia distinguibile in `welcome_trigger`
 * quante welcome sono state salvate da questa via.
 */
export const welcomeOnConfirmation = onDocumentWritten(
  {
    document: 'newsletter_subscribers/{email}',
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async (event) => {
    const before = event.data?.before?.data() || null;
    const after = event.data?.after?.data() || null;
    if (!hasRelevantNewsletterSubscriberFieldChange(before, after, WELCOME_TRIGGER_FIELDS)) return;
    if (!shouldAttemptWelcome({ before, after })) return;

    const email = String(after.email || event.params?.email || '').trim().toLowerCase();
    if (!email.includes('@')) return;

    try {
      const result = await sendNewsletterWelcomeEmail({
        email,
        // `after` E' il documento iscritto, quindi la catena canonica si
        // applica qui senza una lettura in piu'. La riga di prima
        // (`after.locale || after.source_locale || 'it'`) sbagliava due volte:
        // `source_locale` vive solo sugli `events` e non su questo documento,
        // e rendendo sempre un valore veritiero cortocircuitava la catena del
        // chiamato, che `preferred_locale` non lo vedeva mai. Per un iscritto
        // che ha espresso una preferenza dopo l'iscrizione, trigger e path
        // `confirm` mandavano la stessa welcome in due lingue diverse a
        // seconda di chi vinceva la corsa (follow-up #6273).
        locale: resolveSubscriberLocale(after),
        trigger: 'firestore_trigger',
      });
      console.log('[welcomeOnConfirmation] outcome:', result.success ? 'sent' : (result.skipped || result.error || 'unknown'));
    } catch (error) {
      // Un errore qui non deve rimettere in coda la scrittura: la welcome ha
      // già la sua rete (lo step 0 del drip), e un retry infinito su un errore
      // permanente costerebbe più del messaggio che sta cercando di mandare.
      console.error('[welcomeOnConfirmation] Error:', error?.message || error);
    }
  },
);

export const newsletterSendWelcome = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ success: false, error: 'method_not_allowed' });
 return;
 }

 const email = String(req.body?.email || '').trim().toLowerCase();
 const locale = String(req.body?.locale || 'it').trim();

 if (!email || !email.includes('@')) {
 res.status(400).json({ success: false, error: 'invalid_email' });
 return;
 }

 // The pre-confirmed branch: an explicit contextual gate that deliberately
 // skips the confirmation link. Stamped BEFORE the eligibility checks below,
 // because a welcome email that is skipped (already_sent, too_old,
 // suppressed…) is still a real signup whose consent needs a network of
 // origin. Generic authentication never reaches this endpoint.
 await stampConsentIp(req, email);

 try {
 const result = await sendNewsletterWelcomeEmail({ email, locale, trigger: 'presigned' });
 // Response is intentionally opaque: sent / skipped (already_sent,
 // too_old, suppressed, disabled, ...) / subscriber not
 // found / missing secret all return the SAME 200 body, so this public
 // endpoint can't be used to probe an arbitrary address and learn
 // whether it's a recently-confirmed subscriber. Detailed outcome is
 // server-log only; sendNewsletterWelcomeEmail's own richer return
 // value is unchanged for the confirm-handler caller.
 console.log('[newsletterSendWelcome] outcome:', result.success ? 'sent' : (result.skipped || result.error || 'unknown'));
 res.status(200).json({ success: true });
 } catch (error) {
 console.error('[newsletterSendWelcome] Error:', error);
 res.status(500).json({ success: false, error: 'internal_error' });
 }
 },
);

// The trusted write path for a client-side consent act (#5928, phase 1).
//
// The consent banner (#5842/#5920) records its proof with a browser
// `updateDoc`, and `firestore.rules` still carries `allow write: if true` on
// `newsletter_subscribers` — so the `consent_text`, the one field the art. 25
// register exists to establish, is fabricable by anyone with the project id.
// This endpoint is the server-side alternative the rules can later trust: it
// writes the proof (and the IP a browser cannot see) ONLY behind a real proof
// of possession, and ONLY the allowlisted evidence fields.
//
// PROOF OF POSSESSION = `email_verified === true`, ratified by the owner
// 2026-08-15 (no nonce, no new state). That single claim excludes the two
// token paths that mint an arbitrary, unverified `email`
// (newsletterSubscriberAuthSync shell accounts, stripeReaderCore guest emails),
// both `email_verified: false`. The gate, the write plan and the field
// allowlist live in src/lib/newsletterRecordConsentAuth.js, pure and tested;
// this handler only executes them and adds what only the server can observe.
//
// The banner's majority cohort (`ac`-redeemed shells) is `email_verified:
// false`: this refuses them, and the banner falls back to the existing
// client-side write for them — see components/shared/CommunicationsConsentBanner.
const RECORD_CONSENT_EXPECTED_ACT = 'communications_banner_confirm_click';
const RECORD_CONSENT_EXPECTED_ORIGIN = 'communications_consent_banner';
export const newsletterRecordConsent = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 let token = null;
 try {
 const header = req.get('Authorization') || req.get('authorization') || '';
 const match = header.match(/^Bearer\s+(.+)$/i);
 // A rejected token is indistinguishable from no token, by design — the
 // same shape as the shared admin functions and the neighbours above.
 if (match) token = await getAuth().verifyIdToken(match[1]);
 } catch {
 token = null;
 }

 // Gate: method, auth, email_verified, address, claim match — in that order.
 const decision = decideRecordConsent({
 method: req.method,
 token,
 bodyEmail: req.body?.email,
 });
 if (!decision.ok) {
 res.status(decision.status).json({ success: false, error: decision.error });
 return;
 }

 // Only the allowlisted proof fields, act/origin pinned to this surface.
 // A `status`, `active`, `consent_given` or `consent_method` in the body is
 // dropped here (not a key in the allowlist), so the write can never assert
 // them — the register's rule that only a real checkbox claims consent.
 const picked = pickConsentProofFields(req.body?.proof, {
 expectedAct: RECORD_CONSENT_EXPECTED_ACT,
 expectedOrigin: RECORD_CONSENT_EXPECTED_ORIGIN,
 });
 if (!picked.ok) {
 res.status(400).json({ success: false, error: picked.error });
 return;
 }

 const email = decision.email;
 try {
 const ref = getAdminDb().collection('newsletter_subscribers').doc(email);
 const snap = await ref.get();
 // Plan mirrors planNewsletterConsentUpgrade: opt-out first, never create,
 // never overwrite an existing proof. A gate-passed caller who is opted
 // out or already has proof gets a truthful `recorded: false` and NO write.
 const plan = planNewsletterConsentWrite(snap.exists ? snap.data() : null);
 if (plan.write !== true) {
 res.status(200).json({ success: true, recorded: false, reason: plan.reason });
 return;
 }

 // Fields only the server can honestly supply: the network of origin (a
 // value the browser cannot see and a value it was TOLD is worthless —
 // see requestForensics), the UA it actually received, and the act's clock.
 const ipStamp = buildConsentIpStamp(req, new Date().toISOString()) || {};
 const existingIp = snap.data()?.consent_ip;
 if (typeof existingIp === 'string' && existingIp.trim()) {
 delete ipStamp.consent_ip;
 delete ipStamp.consent_ip_recorded_at;
 }
 const write = {
 ...picked.fields,
 consent_source_url:
 typeof req.body?.sourceUrl === 'string' && req.body.sourceUrl.trim()
 ? req.body.sourceUrl.trim()
 : null,
 consent_user_agent: truncateUserAgent(req.get('user-agent')),
 consent_upgraded_at: FieldValue.serverTimestamp(),
 // Server-owned, forced true unconditionally: this handler only runs past
 // decideRecordConsent's email_verified===true gate, so every write it makes
 // IS a verified proof of possession — never read from the body (#5926).
 consent_proof_verified: true,
 ...ipStamp,
 };
 // Field-level merge: `status`, `active` and every counter are left exactly
 // as they are, and a missing document is impossible here (plan returned
 // `no-document` above) so this never creates one.
 await ref.set(write, { merge: true });
 res.status(200).json({ success: true, recorded: true });
 } catch (error) {
 console.error('[newsletterRecordConsent] Error:', error?.message || error);
 res.status(500).json({ success: false, error: 'internal_error' });
 }
 },
);

// E2: Calculator paywall PDF delivery (HTTP endpoint)
export const sendCalculatorReport = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ success: false, error: 'method_not_allowed' });
 return;
 }
 const email = String(req.body?.email || '').trim().toLowerCase();
 const pdfBase64 = typeof req.body?.pdfBase64 === 'string' ? req.body.pdfBase64 : '';
 const resultSummary = req.body?.resultSummary || null;
 const locale = String(req.body?.locale || 'it').trim();
 const sourcePath = String(req.body?.sourcePath || '/').trim();
 // Allowlisted downstream (handleSendCalculatorReport): unknown values
 // fall back to 'calculator_paywall'.
 const source = String(req.body?.source || '').trim();
 try {
 const result = await handleSendCalculatorReport({
 email,
 pdfBase64,
 resultSummary,
 locale,
 sourcePath,
 source,
 });
 res.status(result.status).type('json').json(result.body);
 } catch (error) {
 console.error('[sendCalculatorReport] Error:', error);
 res.status(500).json({ success: false, error: 'internal_error' });
 }
 },
);

/**
 * chatbotInference — Server-side AI inference endpoint for the site chatbot.
 *
 * Keeps provider credentials off the browser, uses Codex Luna Max first, and
 * caches common FAQ answers.
 *
 * POST { messages: [{role, content},...], systemPrompt: string }
 * → { ok: true, text: string, model: string, source: 'cache'|'codex'|'openai-compat' }
 * → { ok: false, error: string, code: string }
 */
export const chatbotInference = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 // Allow localhost/dev environments
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ ok: false, error: 'method_not_allowed', code: 'METHOD' });
 return;
 }

 const messages = req.body?.messages;
 const systemPrompt = String(req.body?.systemPrompt ?? '');

 if (!Array.isArray(messages) || messages.length === 0 || messages.length > 40) {
 res.status(400).json({ ok: false, error: 'invalid_messages', code: 'INVALID' });
 return;
 }

 // Validate message shape
 for (const m of messages) {
 if (!m || typeof m !== 'object' || !m.role || typeof m.content !== 'string') {
 res.status(400).json({ ok: false, error: 'invalid_message_shape', code: 'INVALID' });
 return;
 }
 }

 try {
 const result = await handleChatbotInference({ messages, systemPrompt });
 res.json({ ok: true, ...result });
 } catch (err) {
 const code = String(err?.code ?? 'ERROR');
 const message = String(err?.message ?? 'inference_error');
 console.warn(`[chatbotInference] error code=${code}: ${message}`);
 if (code === '429') {
 res.status(429).json({ ok: false, error: 'rate_limited', code });
 } else if (code === 'CONFIG') {
 res.status(503).json({ ok: false, error: 'service_unavailable', code });
 } else {
 res.status(500).json({ ok: false, error: message, code });
 }
 }
 },
);

/**
 * LinkedIn OAuth2 code exchange → Firebase custom token.
 * Called by the frontend /auth/linkedin/callback SPA page.
 * POST { code, redirectUri } → { ok: true, customToken }
 */
export const linkedinAuthCallback = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: ['https://frontaliereticino.ch', 'http://localhost:3000', 'http://localhost:4173'],
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ ok: false, error: 'method_not_allowed' });
 return;
 }

 const { code, redirectUri, attribution } = req.body || {};
 if (!code || !redirectUri) {
 res.status(400).json({ ok: false, error: 'missing_code_or_redirect_uri' });
 return;
 }

 try {
 const result = await handleLinkedInCallback({ code, redirectUri, attribution });
 res.status(200).json({ ok: true, ...result });
 } catch (err) {
 const status = err.status || 500;
 const message = err.message || 'linkedin_callback_error';
 console.warn(`[linkedinAuthCallback] error status=${status}: ${message}`);
 res.status(status).json({ ok: false, error: message });
 }
 },
);

// Job Alert one-click unsubscribe (RFC 8058 + browser GET)
export const jobAlertUnsubscribe = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'GET' && req.method !== 'POST') {
 res.status(405).send('Method not allowed');
 return;
 }

 // RFC 8058 one-click POST carries alertId/email/token in the URI QUERY STRING
 // (the body is only `List-Unsubscribe=One-Click`), so a POST must read the
 // identifiers from the query too — not just req.body. Merge both (body wins on
 // the rare key collision) so both the footer GET link and the header one-click
 // POST resolve the same params. A POST that read body-only verified an empty
 // email/token → 403 → never unsubscribed, which also hurts sender reputation.
 // …and the private-params header (#5746), which is where the Worker puts
 // `email`/`token` so this call's request-log row cannot pair them.
 const params = resolveRequestParams(req, res);
 const alertId = String(params.alertId || '').trim();
 const email = String(params.email || '').trim();
 const token = String(params.token || '').trim();
 const action = String(params.action || '').trim();

 try {
 const { newsletterSecret } = await getNewsletterSecrets();
 const result = await handleJobAlertUnsubscribe({
 alertId,
 email,
 token,
 secret: newsletterSecret,
 action,
 // Attribution for the write only — read nothing, gate nothing. A bare GET
 // still unsubscribes on the spot; this is what makes a scanner prefetch
 // distinguishable from a human click after the fact. Never throws.
 forensics: buildUnsubscribeForensics(req),
 });

 // RFC 8058 POST returns 200 with no body
 if (req.method === 'POST') {
 res.status(result.status).type('text').send(result.status === 200 ? 'OK' : 'Error');
 } else {
 res.status(result.status).type('html').send(result.html);
 }
 } catch (error) {
 console.error('[jobAlertUnsubscribe] Error:', error);
 res.status(500).type('html').send('<h1>Errore interno</h1><p>Riprova più tardi.</p>');
 }
 },
);

export const savedJobsDigestUnsubscribe = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'GET' && req.method !== 'POST') {
 res.status(405).send('Method not allowed');
 return;
 }

 // Same RFC 8058 query+body merge as jobAlertUnsubscribe above — the
 // one-click POST carries uid/email/token in the query string, not the body.
 // Plus the private-params header (#5746) — five requests in seven days, and the
 // same class of credential as the 2.986 next door. A fix that skipped the three
 // small endpoints would be the "misura sull'endpoint principale" the issue's
 // remeasurement warns about.
 const params = resolveRequestParams(req, res);
 const uid = String(params.uid || '').trim();
 const email = String(params.email || '').trim();
 const token = String(params.token || '').trim();

 try {
 const { newsletterSecret } = await getNewsletterSecrets();
 const result = await handleSavedJobsDigestUnsubscribe({
 uid,
 email,
 token,
 secret: newsletterSecret,
 forensics: buildUnsubscribeForensics(req),
 });

 if (req.method === 'POST') {
 res.status(result.status).type('text').send(result.status === 200 ? 'OK' : 'Error');
 } else {
 res.status(result.status).type('html').send(result.html);
 }
 } catch (error) {
 console.error('[savedJobsDigestUnsubscribe] Error:', error);
 res.status(500).type('html').send('<h1>Errore interno</h1><p>Riprova più tardi.</p>');
 }
 },
);

export const applicationIntentReminderUnsubscribe = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'GET' && req.method !== 'POST') {
 res.status(405).send('Method not allowed');
 return;
 }

 const params = resolveRequestParams(req, res);
 const uid = String(params.uid || '').trim();
 const email = String(params.email || '').trim();
 const token = String(params.token || '').trim();

 try {
 const { newsletterSecret } = await getNewsletterSecrets();
 const result = await handleApplicationIntentReminderUnsubscribe({
 uid,
 email,
 token,
 secret: newsletterSecret,
 forensics: buildUnsubscribeForensics(req),
 });

 if (req.method === 'POST') {
 res.status(result.status).type('text').send(result.status === 200 ? 'OK' : 'Error');
 } else {
 res.status(result.status).type('html').send(result.html);
 }
 } catch (error) {
 console.error('[applicationIntentReminderUnsubscribe] Error:', error);
 res.status(500).type('html').send('<h1>Errore interno</h1><p>Riprova più tardi.</p>');
 }
 },
);

export const outreachUnsubscribe = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'GET' && req.method !== 'POST') {
 res.status(405).send('Method not allowed');
 return;
 }

 // RFC 8058 one-click POST carries c (companyKey) + t (token) in the URI QUERY
 // STRING (the body is only `List-Unsubscribe=One-Click`), so a POST must read
 // identifiers from the query too — not just req.body. Merge both (body wins on
 // the rare key collision) so the footer GET link and the header one-click POST
 // resolve the same params. Mirrors jobAlertUnsubscribe.
 // Plus the private-params header (#5746). `t` is a credential like any other
 // even though it is one letter long, and `c` stays on the URL: a company key is
 // not a person.
 const params = resolveRequestParams(req, res);
 const companyKey = String(params.c || '').trim();
 const token = String(params.t || '').trim();

 try {
 const { newsletterSecret } = await getNewsletterSecrets();
 const result = await handleOutreachUnsubscribe({
 companyKey,
 token,
 secret: newsletterSecret,
 forensics: buildUnsubscribeForensics(req),
 });

 // RFC 8058 POST returns 200 with no body
 if (req.method === 'POST') {
 res.status(result.status).type('text').send(result.status === 200 ? 'OK' : 'Error');
 } else {
 res.status(result.status).type('html').send(result.html);
 }
 } catch (error) {
 console.error('[outreachUnsubscribe] Error:', error);
 res.status(500).type('html').send('<h1>Errore interno</h1><p>Riprova più tardi.</p>');
 }
 },
);

/**
 * outreachStopReply — server-side auto-suppress from a STOP / UNSUBSCRIBE reply
 * (follow-up #2620, item 2). The Cloudflare Email Worker
 * (infra/cloudflare-email-worker/stop-reply-handler.js) POSTs the parsed inbound
 * reply { from, subject, body } with a shared secret (NEWSLETTER_SECRET) in the
 * `x-stop-secret` header; this writes employer_outreach_suppression/{companyKey}
 * the same way the one-click path does. POST-only, secret-gated.
 */
export const outreachStopReply = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: false,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).send('Method not allowed');
 return;
 }
 try {
 const { newsletterSecret } = await getNewsletterSecrets();
 const body = req.body || {};
 const result = await handleOutreachStopReply({
 from: body.from,
 subject: body.subject,
 body: body.body,
 secret: newsletterSecret,
 providedSecret: String(req.get('x-stop-secret') || ''),
 });
 res.status(result.status).type('text').send(result.body);
 } catch (error) {
 console.error('[outreachStopReply] Error:', error);
 res.status(500).type('text').send('error');
 }
 },
);

/**
 * inboundBounceReport — records a delivery report (RFC 3464 bounce) that
 * arrived as INBOUND MAIL. Maileroo's return_path for our domain is a local
 * part on frontaliereticino.ch and our MX are Cloudflare, so an ISP that
 * accepts at SMTP time and rejects afterwards reports to us and never to the
 * ESP: without this endpoint those bounces are invisible to the suppression
 * model (measured 2026-08-21 — see functions/src/inboundBounceReport.js).
 * The Cloudflare Email Worker parses the report and POSTs the extracted fields
 * with the shared secret in `x-stop-secret`. POST-only, secret-gated.
 */
export const inboundBounceReport = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: false,
  },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).send('Method not allowed');
      return;
    }
    try {
      const { newsletterSecret } = await getNewsletterSecrets();
      const body = req.body || {};
      const result = await handleInboundBounceReport({
        recipient: body.recipient,
        status: body.status,
        action: body.action,
        diagnosticCode: body.diagnosticCode,
        campaignId: body.campaignId,
        originalMessageId: body.originalMessageId,
        reportingMta: body.reportingMta,
        secret: newsletterSecret,
        providedSecret: String(req.get('x-stop-secret') || ''),
      });
      res.status(result.status).type('text').send(result.body);
    } catch (error) {
      console.error('[inboundBounceReport] Error:', error);
      res.status(500).type('text').send('error');
    }
  },
);

export const applicationConciergePaymentReminderUnsubscribe = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: true,
  },
  async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.status(405).send('Method not allowed');
      return;
    }

    const params = resolveRequestParams(req, res);
    try {
      const { newsletterSecret } = await getNewsletterSecrets();
      const result = await handleApplicationConciergePaymentReminderUnsubscribe({
        uid: String(params.uid || '').trim(),
        token: String(params.token || '').trim(),
        secret: newsletterSecret,
        forensics: buildUnsubscribeForensics(req),
      });
      if (req.method === 'POST') {
        res.status(result.status).type('text').send(result.status === 200 ? 'OK' : 'Error');
      } else {
        res.status(result.status).type('html').send(result.html);
      }
    } catch (error) {
      console.error('[applicationConciergePaymentReminderUnsubscribe] Error:', error instanceof Error ? error.name : 'unknown');
      res.status(500).type('html').send('<h1>Errore interno</h1><p>Riprova più tardi.</p>');
    }
  },
);

/**
 * outreachReplyTrack — records ANY inbound cold-email reply (not just STOP) so
 * the admin dashboard can show whether a company replied. The Cloudflare Email
 * Worker POSTs { from, subject } for every inbound reply with the shared secret
 * in `x-stop-secret`; this upserts employer_outreach_replies/{companyKey}.
 * Additive to outreachStopReply (which still handles STOP suppression).
 * POST-only, secret-gated.
 */
export const outreachReplyTrack = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: false,
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).send('Method not allowed');
 return;
 }
 try {
 const { newsletterSecret } = await getNewsletterSecrets();
 const body = req.body || {};
 const result = await handleOutreachReplyTrack({
 from: body.from,
 subject: body.subject,
 secret: newsletterSecret,
 providedSecret: String(req.get('x-stop-secret') || ''),
 });
 res.status(result.status).type('text').send(result.body);
 } catch (error) {
 console.error('[outreachReplyTrack] Error:', error);
 res.status(500).type('text').send('error');
 }
 },
);

/**
 * employerInsights — HMAC-gated JSON read API for the per-company stats page
 * (/azienda/<companyKey>/). GET ?c=<companyKey>&t=<token> → returns the
 * employer_insights/{companyKey} doc. cors:true so the SPA can fetch it.
 */
export const employerInsights = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: true,
 },
 async (req, res) => {
 if (req.method !== 'GET') {
 res.status(405).json({ error: 'method_not_allowed' });
 return;
 }
 const companyKey = String(req.query.c || '').trim();
 const token = String(req.query.t || '').trim();
 try {
 const { newsletterSecret } = await getNewsletterSecrets();
 const result = await handleEmployerInsights({ companyKey, token, secret: newsletterSecret });
 res.status(result.status).json(result.body);
 } catch (error) {
 console.error('[employerInsights] Error:', error);
 res.status(500).json({ error: 'internal' });
 }
 },
);

/**
 * reCAPTCHA Enterprise token verification.
 * POST { token: string, action: string } → { ok, score, threshold, passed }
 * Used by Contact form and Feedback form to gate submissions before they
 * reach Firestore / GitHub. Runs createAssessment server-side so the
 * "unprotected events" alert goes away.
 */
export const verifyRecaptcha = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://www.frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 if (req.method !== 'POST') {
 res.status(405).json({ ok: false, error: 'method_not_allowed', code: 'METHOD' });
 return;
 }

 try {
 const { status, body } = await handleRecaptchaVerification(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[verifyRecaptcha] Unhandled error:', error);
 res.status(500).json({ ok: false, error: 'internal_error', code: 'INTERNAL' });
 }
 },
);

// ── Publisher portal (paid job postings) ──────────────────────────────────
// Create a Stripe Checkout Session (subscription mode, 30-day auto-renew).
// Authenticated publisher only; price is recomputed server-side from the
// referenced publisher_jobs (client amount is never trusted).
export const createPublisherCheckout = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 try {
 const { status, body } = await handleCreatePublisherCheckout(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[createPublisherCheckout]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Pay-first funnel: spend prepaid ad-unit credits (or the unlimited azienda
// plan) purchased via createPublisherCheckout({prepaid:true,...}) to create
// publisher_jobs docs directly as 'paid'. Authenticated publisher only.
export const attachPublisherJob = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 try {
 const { status, body } = await handleAttachPublisherJob(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[attachPublisherJob]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Self-serve subscription management (cancel / payment method / invoices) via
// Stripe's hosted Billing Portal.
export const createPublisherBillingPortal = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 try {
 const { status, body } = await handleCreateBillingPortal(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[createPublisherBillingPortal]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Publisher-initiated archive of one of their own ads. Removes it from the live
// slice without touching the Stripe subscription (the paid slot stays reusable).
export const archivePublisherAd = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 try {
 const { status, body } = await handleArchivePublisherAd(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[archivePublisherAd]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Publisher-initiated restore of an archived ad. Re-lists it: free → published,
// sponsored with a still-active subscription → paid (reusing the slot, no new
// charge), otherwise → draft (must run a fresh checkout). Inverse of archive.
export const restorePublisherAd = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 try {
 const { status, body } = await handleRestorePublisherAd(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[restorePublisherAd]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// ── Reader no-ads subscription (#3655, part 2/2 of #2961) ─────────────────
// Create a Stripe Checkout Session (subscription mode) for the CHF 2.99/month
// reader ad-free plan. Works both signed-in and signed-out (guest path —
// Stripe collects the email, identity is resolved post-payment via
// claimReaderCheckout below); fully separate from the publisher checkout
// above (different price, different Firestore collection).
export const createReaderCheckout = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: [
      'https://frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleCreateReaderCheckout(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[createReaderCheckout]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Post-payment reconciliation for the guest checkout path: exchanges a
// completed Checkout Session id for a Firebase custom auth token so the SPA
// can sign the payer in. No verifyCaller — the Session id itself is the
// proof of payment (see handleClaimReaderCheckout's own doc comment).
export const claimReaderCheckout = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: [
      'https://frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleClaimReaderCheckout(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[claimReaderCheckout]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Self-serve reader subscription management (cancel / payment method /
// invoices) via Stripe's hosted Billing Portal.
export const createReaderBillingPortal = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: [
      'https://frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleCreateReaderBillingPortal(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[createReaderBillingPortal]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// One-time consulting-session payment (replaces the dead Calendly booking
// links on /consulenza/). Public/anonymous — no verifyCaller, unlike the
// reader/publisher checkouts above, since visitors are anonymous SEO-funnel
// searchers who shouldn't need a Firebase account to pay for a session.
export const createConsultingCheckout = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: true,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleCreateConsultingCheckout(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[createConsultingCheckout]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// One-off assisted-application payment. The request is authenticated so the
// resulting order can be owner-gated for the post-payment CV upload; the price
// and payment state are still controlled exclusively by the server/webhook.
const ASSISTED_APPLICATION_CHECKOUT_CORS = [
  'https://frontaliereticino.ch',
  'https://www.frontaliereticino.ch',
  'https://frontaliere-ticino.web.app',
  'https://frontaliere-ticino.firebaseapp.com',
  /^http:\/\/localhost(:\d+)?$/,
];

export const createAssistedApplicationCheckout = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    // Only a concierge-proposal checkout still waits for the fit analysis (bounded
    // provider chain); the normal checkout answers from the cached verdict.
    timeoutSeconds: 120,
    cors: ASSISTED_APPLICATION_CHECKOUT_CORS,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleCreateAssistedApplicationCheckout(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[createAssistedApplicationCheckout]',
        error instanceof Error ? error.message : String(error),
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Fit of the candidate's ready CV to the posting of an open paid offer: the AI
// analysis the checkout used to wait for. Verdicts are cached per user.
export const checkAssistedApplicationFit = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 120,
    cors: ASSISTED_APPLICATION_CHECKOUT_CORS,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleCheckAssistedApplicationFit(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[checkAssistedApplicationFit]',
        error instanceof Error ? error.message : String(error),
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// «Incolla link»: reads the posting a candidate pasted (public pages only, one protection against internal
// addresses) and answers what the page can say before paying. Closed unless PASTE_LINK_APPLICATION is `on`.
export const previewExternalPosting = onRequest(
  {
    region: 'europe-west6',
    memory: '512MiB',
    timeoutSeconds: 90,
    cors: ASSISTED_APPLICATION_CHECKOUT_CORS,
  },
  async (req, res) => {
    try {
      const { status, body } = await handlePreviewExternalPosting(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[previewExternalPosting]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Resume an assisted-application payment from the order page or its recovery
// email. The server re-checks ownership, the public posting and the provider
// state before returning a live checkout URL/id.
export const resumeAssistedApplicationPayment = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 60,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleResumeAssistedApplicationPayment(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[resumeAssistedApplicationPayment]',
        error instanceof Error ? error.message : String(error),
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Application concierge endpoints use their own parent service and proposal API.
// Expire active concierge entitlements after their fixed 30-day window. The
// candidate endpoints enforce the same timestamp, so this is only a backstop.
export const sweepApplicationConciergeLifecycle = onSchedule(
  // Poll more frequently than the one-hour eligibility interval so scheduler
  // phase drift cannot postpone a due refresh by another full hour. claimRefresh
  // keeps the Firestore lease/idempotency boundary unchanged.
  { region: 'europe-west6', schedule: 'every 15 minutes', timeZone: 'Europe/Zurich', memory: '512MiB', timeoutSeconds: 540 },
  async () => {
    const db = getAdminDb();
    const failures = [];
    // Owner decision 2026-11-11: proposals left undecided for 12 hours are accepted by the platform, first,
    // so the matching run each acceptance queues is coalesced by the lifecycle sweep below.
    try {
      await runConciergeAutoAcceptSweep({ db });
    } catch (error) {
      failures.push(error);
      console.error('[sweepApplicationConciergeLifecycle] auto-accept failed', error instanceof Error ? error.message : String(error));
    }
    try {
      await runConciergeLifecycleSweep({ db });
    } catch (error) {
      failures.push(error);
      console.error('[sweepApplicationConciergeLifecycle]', error instanceof Error ? error.message : String(error));
    }
    try {
      const summary = await cleanupConciergeMaterialCopies({ db,
        getBucket: () => getAssistedApplicationStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET) });
      if (summary.scanned || summary.failed) console.log('[sweepApplicationConciergeLifecycle] material copy cleanup', summary);
    } catch (error) {
      failures.push(error);
      console.error('[sweepApplicationConciergeLifecycle] material copy cleanup failed', error instanceof Error ? error.message : String(error));
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Concierge lifecycle maintenance failed');
  },
);

// Fixed-time cron, not `every 24 hours` / `every 60 minutes`: Cloud Scheduler counts an
// `every N` interval from the job's last update, and each Cloud Functions deploy re-upserts
// the job. With deploys more often than N (60 runs in 7 days, median gap 47 min) the daily
// purges did not fire for 114 h (2026-12-14 -> 12-19). Same fix as refreshPlateAuctions.
// tests/functions-scheduler-fixed-cron.test.ts keeps every `every N hours` / `every 60 minutes` out.
export const sweepApplicationConciergeServices = onSchedule(
  { region: 'europe-west6', schedule: '45 0 * * *', timeZone: 'Europe/Zurich', memory: '256MiB' },
  async () => {
    try {
      const summary = await expireApplicationConciergeServices({ db: getAdminDb() });
      if (summary.expired) console.log('[sweepApplicationConciergeServices]', summary);
    } catch (error) {
      console.error('[sweepApplicationConciergeServices]', error instanceof Error ? error.message : String(error));
    }
  },
);

export const sweepApplicationConciergePaymentReminders = onSchedule(
  {
    region: 'europe-west6',
    schedule: '58 * * * *',
    timeZone: 'Europe/Zurich',
    memory: '512MiB',
    timeoutSeconds: 540,
  },
  async () => {
    try {
      const summary = await runApplicationConciergePaymentReminderSweep({ db: getAdminDb() });
      if (summary.sent || summary.failed || summary.reason) {
        console.log('[sweepApplicationConciergePaymentReminders]', summary);
      }
    } catch (error) {
      console.error(
        '[sweepApplicationConciergePaymentReminders]',
        error instanceof Error ? error.name : 'unknown',
      );
      throw error;
    }
  },
);

// API key before changing the order state.
// One-off €39.99 checkout for the 30-day / 10-position application concierge.
export const createApplicationConciergeCheckout = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleCreateApplicationConciergeCheckout(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[createApplicationConciergeCheckout]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Keep the authoritative user choice current and clear attribution after withdrawal.
export const syncApplicationConciergeMetaConsent = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleSyncApplicationConciergeMetaConsent(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[syncApplicationConciergeMetaConsent]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Candidate portal API: all state changes remain server-side.
export const applicationConcierge = onRequest(
  {
    region: 'europe-west6',
    memory: '512MiB',
    timeoutSeconds: 60,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const { status, body } = await handleApplicationConcierge(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[applicationConcierge]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Owner API: list services and add the internal proposal queue.
export const manageApplicationConcierge = onRequest(
  {
    region: 'europe-west6',
    memory: '512MiB',
    timeoutSeconds: 60,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleManageApplicationConcierge(req);
      res.status(status).json(body);
    } catch (error) {
      console.error('[manageApplicationConcierge]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// SumUp Hosted Checkout callback for assisted applications. SumUp sends only
// the checkout id; the handler re-fetches the checkout with the server-side
// API key before changing the order state.
export const sumupAssistedApplicationWebhook = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: false,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleAssistedApplicationSumUpWebhook(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[sumupAssistedApplicationWebhook]',
        error instanceof Error ? error.message : String(error),
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Isolated sandbox checkout for validating SumUp's Google Pay widget. It uses
// its own Firestore ledger and webhook so a simulated payment cannot enter the
// production assisted-application workflow.
export const createSumUpPaymentTestCheckout = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: SUMUP_PAYMENT_TEST_ORIGINS,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleCreateSumUpPaymentTestCheckout(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[createSumUpPaymentTestCheckout]',
        error instanceof Error ? error.message : String(error),
      );
      res.status(502).json({ ok: false, error: 'sandbox_checkout_unavailable' });
    }
  },
);

export const getSumUpPaymentTestStatus = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 15,
    cors: SUMUP_PAYMENT_TEST_ORIGINS,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleGetSumUpPaymentTestStatus(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[getSumUpPaymentTestStatus]',
        error instanceof Error ? error.message : String(error),
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

export const sumupPaymentTestWebhook = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: false,
  },
  async (req, res) => {
    try {
      const { status, body } = await handleSumUpPaymentTestWebhook(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[sumupPaymentTestWebhook]',
        error instanceof Error ? error.message : String(error),
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// «Paga dopo»: the candidate registers a card (0 € SumUp checkout, 3DS in the payment widget) instead of paying
// now; the fee is charged once, after the application was sent. Same authentication, CORS and region as the
// checkout. Remote Config `ASSISTED_APPLICATION_PAY_ON_SUBMISSION` (`on`) gates new registrations only.
export const createAssistedApplicationCardSetup = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 60,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleCreateAssistedApplicationCardSetup(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[createAssistedApplicationCardSetup]',
        error instanceof Error ? error.name : 'error',
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Versioned status-check route for a SumUp setup widget with a lost callback. It is separate from creation so
// an old deployment returns 404 without invoking the legacy replacement behavior for an unknown checkout state.
export const verifyAssistedApplicationCardSetup = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 60,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleVerifyAssistedApplicationCardSetup(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[verifyAssistedApplicationCardSetup]',
        error instanceof Error ? error.name : 'error',
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// SumUp retries webhook delivery, but a callback can still be acknowledged
// while the provider is processing a later attempt. Re-check recent, unpaid
// assisted-app checkouts so a provider-confirmed PAID state cannot remain
// locked in the local ledger indefinitely.
export const reconcileAssistedApplicationSumUpPayments = onSchedule(
  {
    region: 'europe-west6',
    schedule: 'every 30 minutes',
    timeZone: 'Europe/Zurich',
    memory: '256MiB',
    timeoutSeconds: 120,
  },
  async () => {
    try {
      const summary = await runAssistedApplicationSumUpReconciliation({ db: getAdminDb() });
      if (summary.promoted || summary.errors) {
        console.log('[reconcileAssistedApplicationSumUpPayments]', summary);
      }
    } catch (error) {
      console.error(
        '[reconcileAssistedApplicationSumUpPayments]',
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  },
);

// Record the explicit "Candidati" intent before the browser leaves for the
// employer. The endpoint is anonymous-compatible for organic visitors, while
// a verified Firebase token lets the writer retain a stable account identity.
// Firestore writes stay server-side; the client collection is deny-by-rule.
export const recordApplicationIntent = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 15,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleRecordApplicationIntent(req);
      res.status(status).json(body);
    } catch (error) {
      console.error(
        '[recordApplicationIntent]',
        error instanceof Error ? error.message : String(error),
      );
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// A message from the contact page reaches a person from here, whatever mail app the visitor has (or has not).
export const notifyContactSubmission = onDocumentCreated(
  { region: 'europe-west6', memory: '256MiB', retry: true, document: 'contact_submissions/{submissionId}' },
  async (event) => {
    // Retried until the providers answer, for one day.
    if (Date.now() - Date.parse(event.time) > 24 * 60 * 60 * 1000) {
      console.error('[notifyContactSubmission] given up after a day', event.params.submissionId);
      return;
    }
    const result = await handleContactSubmission(event.params.submissionId, { db: getAdminDb() });
    if (result.skipped === 'daily_cap') console.error('[notifyContactSubmission] daily cap reached, message stored only', event.params.submissionId);
    if (result.skipped === 'unconfirmed') console.error('[notifyContactSubmission] no provider confirmed the delivery, message stored', event.params.submissionId);
    if (!result.ok) throw new Error(`contact_notice_failed:${result.error}`);
  },
);

// Fires when the client's intake-form update lands on consulting_orders
// (detailsSubmitted false → true, gated by firestore.rules) — emails both
// the customer and the internal inbox via the shared cascade. onDocumentWritten
// (not onDocumentUpdated, which isn't imported elsewhere in this bundle) to
// match this file's existing before/after-diff convention (see
// backfillJobAlertOnNewsletterSignup below).
export const notifyConsultingDetailsSubmitted = onDocumentWritten(
  { region: 'europe-west6', memory: '256MiB', document: 'consulting_orders/{orderId}' },
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return; // ignore deletes
    const afterData = after.data();
    const beforeData = event.data?.before?.exists ? event.data.before.data() : null;
    try {
      // Paid → email the customer the intake link and the internal inbox, so a
      // closed success page no longer strands a paying customer.
      const paid = await handleConsultingOrderPaid(beforeData, afterData, event.params.orderId, { db: getAdminDb() });
      if (!paid.ok) console.error('[notifyConsultingDetailsSubmitted] paid notice', paid.error);
      const result = await handleConsultingDetailsSubmitted(beforeData, afterData);
      if (!result.ok) console.error('[notifyConsultingDetailsSubmitted]', result.error);
    } catch (error) {
      console.error(
        '[notifyConsultingDetailsSubmitted]',
        error instanceof Error ? error.message : String(error),
      );
    }
  },
);

// Backstop for the paid-consultation notice above: retries a notice that
// failed in the last 72 h (the trigger fires only once per write).
export const sweepConsultingPaidNotices = onSchedule(
  { region: 'europe-west6', schedule: '46 * * * *', timeZone: 'Europe/Zurich', memory: '256MiB' },
  async () => {
    try {
      const summary = await runConsultingPaidNoticeSweep({ db: getAdminDb() });
      if (summary.sent > 0 || summary.failed > 0) console.log('[sweepConsultingPaidNotices]', summary);
    } catch (error) {
      console.error('[sweepConsultingPaidNotices]', error instanceof Error ? error.message : String(error));
    }
  },
);

// Stripe webhook — the ONLY path that flips a job to 'paid'. Needs the raw body
// for signature verification (cors:false; Firebase provides req.rawBody).
export const stripeWebhook = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 60,
 cors: false,
 },
 async (req, res) => {
 try {
 const { status, body } = await handleStripeWebhook(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[stripeWebhook]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Anti-spam: cap free-tier self-published ads per publisher per day; over the
// cap the new ad is flipped to 'rejected' (kept out of the slice).
export const enforcePublisherFreeCap = onDocumentCreated(
 { region: 'europe-west6', memory: '256MiB', document: 'publisher_jobs/{jobId}' },
 async (event) => {
 const snap = event.data;
 if (!snap) return;
 try {
 await enforceFreeTierCap(snap.data(), event.params.jobId);
 } catch (error) {
 console.error('[enforcePublisherFreeCap]', error instanceof Error ? error.message : String(error));
 }
 },
);

// Forward a candidate application to the publisher's chosen email (read
// server-side; never exposed to the client). Fires on application create —
// firestore.rules guarantees consentGiven == true for every created doc.
export const forwardPublisherApplication = onDocumentCreated(
 { region: 'europe-west6', memory: '256MiB', document: 'applications/{appId}' },
 async (event) => {
 const snap = event.data;
 if (!snap) return;
 try {
 const result = await handleForwardApplication(snap.data(), event.params.appId);
 if (!result.ok) console.error('[forwardPublisherApplication]', result.error);
 } catch (error) {
 console.error('[forwardPublisherApplication]', error instanceof Error ? error.message : String(error));
 }
 },
);

// Closes the 522-orphan gap (lead-capture gates write Firestore directly, no
// Auth account): silently create a shadow Auth user, single site-wide
// mechanism instead of patching all ~16 capture call sites. It is a write
// trigger rather than a create-only trigger because a re-registration updates
// the existing account-deletion tombstone instead of creating a new document;
// only the write that clears that tombstone is eligible for the new Auth user.
export const syncNewsletterSubscriberAuth = onDocumentWritten(
 { region: 'europe-west6', memory: '256MiB', retry: true, document: 'newsletter_subscribers/{email}' },
 async (event) => {
 const emailId = event.params.email;
 if (emailId === '_meta_') return;
 const before = event.data?.before;
 const after = event.data?.after;
 if (!after?.exists) return;
 const isNewDocument = !before?.exists;
 if (!isNewDocument && !hasRelevantNewsletterSubscriberFieldChange(
  before.data(),
  after.data(),
  NEWSLETTER_AUTH_TRIGGER_FIELDS,
 )) return;
 const wasAccountDeleted = before?.exists && isAccountDeletedTombstone(before.data());
 const clearedAccountDeletion = wasAccountDeleted && !isAccountDeletedTombstone(after.data());
 if (isNewDocument && isAccountDeletedTombstone(after.data())) return;
 if (!isNewDocument && !clearedAccountDeletion) return;
 try {
 const result = await syncAuthAccountForSubscriber(emailId);
 if (result.created) console.log(`[syncNewsletterSubscriberAuth] created Auth user for ${emailId}`);
 if (result.reason === 'tombstone_check_failed') {
 throw new Error(result.error || 'subscriber state unavailable');
 }
 } catch (error) {
 console.error('[syncNewsletterSubscriberAuth]', error instanceof Error ? error.message : String(error));
 throw error;
 }
 },
);

// v1 (not v2/identity's beforeUserDeleted) deliberately: that's a blocking
// function requiring Identity Platform, an upgrade this project doesn't have
// confirmed. functions.auth.user().onDelete() is a plain non-blocking gen1
// trigger that works on any stock Firebase Auth project — fires AFTER
// deleteCurrentUser() (services/authService.ts) removes the Auth user, and
// cascade-deletes the now-permanently-unreachable users/{uid} + savedJobs,
// plus tombstones email-keyed newsletter / job-alert subscriber docs (client
// rules deny delete on newsletter_subscribers, so the profile wipe cannot).
export const cleanupUserDataOnAccountDelete = functionsV1.runWith({ failurePolicy: true }).auth.user().onDelete(async (user) => {
 try {
 // CAPI and late consent/checkouts must see the deletion boundary before any
 // potentially slow Remote Config lookup for the email-affinity secret.
 const firestore = getAdminDb();
 await writeApplicationIntentAccountDeletionBarrier(user.uid, firestore);
 // NEWSLETTER_SECRET keys the pseudonymous click-affinity profile. A Remote
 // Config failure throws here, and failurePolicy retries the whole cleanup.
 const { newsletterSecret } = await getNewsletterSecrets();
 const result = await cleanupUserDataForDeletedAccount(
  { uid: user.uid, email: user.email },
  firestore,
  { newsletterSecret },
 );
 console.log(`[cleanupUserDataOnAccountDelete] uid=${user.uid} deletedSavedJobs=${result.deletedSavedJobs} tombstonedApplicationIntents=${result.tombstonedApplicationIntents} tombstonedNewsletter=${result.tombstonedNewsletter} tombstonedJobAlert=${result.tombstonedJobAlert} affinityProfileErased=${result.affinityProfileErased}`);
 } catch (error) {
 console.error('[cleanupUserDataOnAccountDelete]', error instanceof Error ? error.message : String(error));
 throw error;
 }
});

// Real-time counterpart of scripts/backfill-jobalerts-from-newsletter.mjs:
// every newsletter subscriber record gets the base newsletter + job-alert
// relationship, instead of waiting for the next manual batch run. The alert
// starts broad when no context is available and is refined by later searches,
// visits and clicks. Shares its decision logic with the batch script via
// jobAlertBackfillCore.js. Newsletter lifecycle exclusions and explicit
// suppression remain enforced by the shared predicate; confirmation proof is
// not a gate here.
//
// onDocumentWritten (not onDocumentCreated): social sign-in flows
// (services/authService.ts) write this doc twice, unsequenced — an
// un-awaited auth-fields-only write races the full signal-carrying upsert,
// and the bare write structurally tends to land first. A one-shot create
// hook would see zero signal and skip the subscriber permanently once the
// real signal arrives via a later merge. A bare auth/profile write is ignored
// until the document carries subscriber fields; the first such write is
// processed even when no signal is available yet. signalTierChanged still
// gates later enrichment writes, so routine engagement writes remain a cheap
// no-op.
export const backfillJobAlertOnNewsletterSignup = onDocumentWritten(
 { region: 'europe-west6', memory: '256MiB', retry: true, document: 'newsletter_subscribers/{email}' },
 async (event) => {
 const emailId = event.params.email;
 if (emailId === '_meta_') return;
 const after = event.data?.after;
 if (!after?.exists) return; // ignore deletes
 const before = event.data?.before;
 const beforeData = before?.exists ? before.data() : null;
 const created = !beforeData;
 const afterData = after.data();
 if (!created && !hasRelevantNewsletterSubscriberFieldChange(
  beforeData,
  afterData,
  JOB_ALERT_BACKFILL_TRIGGER_FIELDS,
 )) return;
 // A bare profile/auth write is not a newsletter subscription. Once the
 // document carries the normal subscriber shape, legacy rows without the
 // newer registration marker follow the same no-proof-gate path as new rows.
 if (!hasNewsletterSubscriberRecord(afterData)) return;
 const clearedAccountDeletion = beforeData
  && isAccountDeletedTombstone(beforeData)
  && !isAccountDeletedTombstone(afterData);
 const subscriberRecordAppeared = !hasNewsletterSubscriberRecord(beforeData);
 // A fresh registration can reuse the old signal fields, so the tier itself
 // may not change. The first complete subscriber record and a cleared
 // lifecycle marker are legitimate eligibility edges. Ordinary
 // profile/engagement writes still remain no-ops.
 if (!created && !subscriberRecordAppeared && !signalTierChanged(beforeData, afterData) && !clearedAccountDeletion) return;
 try {
 const result = await handleNewsletterSubscriberCreated(emailId, afterData);
 if (result.created) {
 console.log(`[backfillJobAlertOnNewsletterSignup] created alert for ${emailId} (${result.tier})`);
 }
 } catch (error) {
 console.error(
 '[backfillJobAlertOnNewsletterSignup]',
 error instanceof Error ? error.message : String(error),
 );
 throw error;
 }
 },
);

// Companion to backfillJobAlertOnNewsletterSignup above: that trigger only
// fires on writes to the newsletter_subscribers/{email} doc itself, so it
// never sees browsing signal landing in the SEPARATE private/personalization
// subcollection (services/behaviorTracker.ts syncs viewedJobs/filterUsage
// there on job-page visits). A subscriber who signed up outside any job
// context (calculator, generic popup) but later browses jobs while logged in
// would otherwise stay "no-signal" forever. Re-checks eligibility via the
// tier-3 personalization fallback (jobAlertBackfillCore.js resolveSignalTier)
// whenever that subdoc changes; skips the extra parent-doc read's tier check
// once flat fields already resolve a real tier, so this stays a cheap no-op
// once a subscriber is (or becomes) tier 1/2 eligible some other way.
export const backfillJobAlertOnPersonalizationSync = onDocumentWritten(
 {
 region: 'europe-west6',
 memory: '256MiB',
 retry: true,
 document: 'newsletter_subscribers/{email}/private/personalization',
 },
 async (event) => {
 const emailId = event.params.email;
 if (!emailId || emailId === '_meta_') return;
 const after = event.data?.after;
 if (!after?.exists) return; // ignore deletes
 try {
 const parentSnap = await getAdminDb().collection('newsletter_subscribers').doc(emailId).get();
 if (!parentSnap.exists) return;
 const parentData = parentSnap.data();
 if (!hasNewsletterSubscriberRecord(parentData)) return;
 if (getSignalTier(parentData) !== 'none') return; // already resolved via flat fields
 const result = await handleNewsletterSubscriberCreated(emailId, parentData, {
 personalization: after.data(),
 });
 if (result.created) {
 console.log(`[backfillJobAlertOnPersonalizationSync] created alert for ${emailId} (${result.tier})`);
 }
 } catch (error) {
 console.error(
 '[backfillJobAlertOnPersonalizationSync]',
 error instanceof Error ? error.message : String(error),
 );
 throw error;
 }
 },
);

// Publisher domain ownership verification (DNS TXT). Authenticated; returns the
// TXT record to add, and on a follow-up call flips domainVerified once present.
export const verifyPublisherDomain = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 try {
 const { status, body } = await handleVerifyPublisherDomain(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[verifyPublisherDomain]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Mint a download link for an application's uploaded CV. Authenticated; the
// publisher dashboard calls this because cv-uploads/** is client-read-denied
// (storage.rules), so the raw object path stored in the doc isn't directly
// fetchable — the server signs a read URL here.
export const getPublisherApplicationCvUrl = onRequest(
 {
 region: 'europe-west6',
 memory: '256MiB',
 timeoutSeconds: 30,
 cors: [
 'https://frontaliereticino.ch',
 'https://frontaliere-ticino.web.app',
 'https://frontaliere-ticino.firebaseapp.com',
 /^http:\/\/localhost(:\d+)?$/,
 ],
 },
 async (req, res) => {
 try {
 const { status, body } = await handleGetApplicationCvUrl(req);
 res.status(status).json(body);
 } catch (error) {
 console.error('[getPublisherApplicationCvUrl]', error instanceof Error ? error.message : String(error));
 res.status(500).json({ ok: false, error: 'internal_error' });
 }
 },
);

// Mint a short-lived read link for the CV owner. The bucket stays client-read-
// denied; this endpoint rechecks the authenticated order owner and payment.
export const getAssistedApplicationCvUrl = onRequest(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleGetAssistedApplicationCvUrl(req, {
        db: getAdminDb(),
        bucket: getAssistedApplicationStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET),
      });
      res.set('Cache-Control', 'no-store');
      res.status(status).json(body);
    } catch (error) {
      console.error('[getAssistedApplicationCvUrl]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Generate a bilingual PDF from the authenticated owner's private CV profile.
export const downloadBilingualCv = onRequest(
  {
    region: 'europe-west6',
    memory: '512MiB',
    timeoutSeconds: 120,
    cors: [
      'https://frontaliereticino.ch',
      'https://www.frontaliereticino.ch',
      'https://frontaliere-ticino.web.app',
      'https://frontaliere-ticino.firebaseapp.com',
      /^http:\/\/localhost(:\d+)?$/,
    ],
  },
  async (req, res) => {
    try {
      const { status, body } = await handleBilingualCvDownload(req, { db: getAdminDb() });
      res.set('Cache-Control', 'private, no-store');
      if (status === 200) {
        res.set('Content-Type', 'application/pdf');
        res.set('Content-Disposition', 'attachment; filename="CV-IT-DE.pdf"');
        res.status(status).send(body);
        return;
      }
      res.status(status).json(body);
    } catch (error) {
      console.error('[downloadBilingualCv]', error instanceof Error ? error.name : 'unknown_error');
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// GDPR retention: purge applications older than the retention window, daily.
export const purgePublisherApplications = onSchedule(
 { region: 'europe-west6', schedule: '50 0 * * *', timeZone: 'Europe/Zurich' },
 async () => {
 try {
 const deleted = await purgeOldApplications();
 if (deleted > 0) console.log(`[purgePublisherApplications] deleted ${deleted} expired application(s)`);
 } catch (error) {
 console.error('[purgePublisherApplications]', error instanceof Error ? error.message : String(error));
 }
 },
);

// Email concierge for the one-off assisted application: on the payment, the
// materials upload and the "submitted" transition, the customer gets an email
// from valerie@ (and Valerie an internal notice). Transition-based, so the
// handler's own `notifications.*` bookkeeping never re-triggers a send.
export const notifyAssistedApplicationOrder = onDocumentWritten(
  // 512MiB: a Word CV of up to 20 MB is read whole to tell its real type, on top of the 190 MB of the bundle.
  { region: 'europe-west6', memory: '512MiB', document: 'assisted_applications/{orderId}' },
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    try {
      const result = await handleAssistedApplicationOrderWritten(
        before,
        after.data(),
        event.params.orderId,
        { db: getAdminDb() },
      );
      if (!result.ok) console.error('[notifyAssistedApplicationOrder]', event.params.orderId, result.error);
    } catch (error) {
      console.error(
        '[notifyAssistedApplicationOrder]',
        error instanceof Error ? error.message : String(error),
      );
    }
  },
);

// The parent bundle has its own notification ledger.
export const notifyApplicationConciergeService = onDocumentWritten(
  { region: 'europe-west6', memory: '256MiB', document: 'application_concierge_services/{serviceId}' },
  async (event) => {
    const afterSnapshot = event.data?.after;
    if (!afterSnapshot?.exists) return;
    const before = event.data.before?.exists ? event.data.before.data() || {} : null;
    const after = afterSnapshot.data() || {};
    const paidTransition = after.paymentStatus === 'paid' && before?.paymentStatus !== 'paid';
    const inheritRenewalMaterials = shouldInheritConciergeRenewalMaterials(before, after);
    if (!paidTransition && !inheritRenewalMaterials) return;
    const db = getAdminDb();
    if (paidTransition) {
      await handleConciergeServiceWritten(before, after, event.params.serviceId, { db });
    }
    if (inheritRenewalMaterials) {
      await inheritConciergeRenewalMaterials({ db, serviceId: event.params.serviceId });
    }
  },
);

// Meta receives Purchase only after the payment ledger moves to verified paid.
// SumUp notifications are re-fetched and validated before that transition; the
// same path also covers verified Stripe payments and the SumUp reconciliation.
export const sendApplicationConciergeMetaPurchase = onDocumentWritten(
  {
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 30,
    retry: true,
    document: 'application_concierge_services/{serviceId}',
  },
  async (event) => {
    const afterSnapshot = event.data?.after;
    if (!afterSnapshot?.exists) return;
    const before = event.data?.before?.exists ? event.data.before.data() || {} : null;
    const eventAfter = afterSnapshot.data() || {};
    const attributionCleanup = {
      metaEventSourceUrl: FieldValue.delete(),
      metaFbp: FieldValue.delete(),
      metaFbc: FieldValue.delete(),
      metaAttributionExpiresAt: FieldValue.delete(),
    };
    if (eventAfter.paymentStatus === 'paid' && before?.paymentStatus !== 'paid') {
      const claim = await afterSnapshot.ref.firestore.runTransaction(async (transaction) => {
        const userId = String(eventAfter.userId || '');
        if (!userId || userId.includes('/')) return null;
        const [currentSnapshot, consentSnapshot, accountDeletionSnapshot] = await Promise.all([
          transaction.get(afterSnapshot.ref),
          transaction.get(afterSnapshot.ref.firestore.collection(META_ADS_CONSENTS_COLLECTION).doc(userId)),
          transaction.get(afterSnapshot.ref.firestore
            .collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(userId)),
        ]);
        if (!currentSnapshot.exists || accountDeletionSnapshot.exists) return null;
        const service = currentSnapshot.data() || {};
        const consent = consentSnapshot.exists ? consentSnapshot.data() || {} : {};
        if (service.paymentStatus !== 'paid'
          || !hasCurrentMetaAdsConsent(service, consent)) return null;
        if (service.metaCapiPurchaseStatus && service.metaCapiPurchaseStatus !== 'sending') return null;
        const claimAtMs = service.metaCapiPurchaseClaimedAt?.toMillis?.() || 0;
        if (service.metaCapiPurchaseStatus === 'sending' && claimAtMs && Date.now() - claimAtMs < 5 * 60 * 1000) {
          return { claimInProgress: true };
        }
        transaction.set(afterSnapshot.ref, {
          metaCapiPurchaseStatus: 'sending',
          metaCapiPurchaseClaimedAt: Timestamp.now(),
        }, { merge: true });
        return { service };
      });
      if (claim?.claimInProgress) throw new Error('meta_capi_purchase_claim_active');
      const current = claim?.service;
      if (!current) return;
      try {
        const result = await sendMetaCapiPurchase(event.params.serviceId, current, {
          beforeSend: async () => afterSnapshot.ref.firestore.runTransaction(async (transaction) => {
            const userId = String(current.userId || '');
            if (!userId || userId.includes('/')) return false;
            const [latestServiceSnapshot, latestConsentSnapshot, latestAccountDeletionSnapshot] = await Promise.all([
              transaction.get(afterSnapshot.ref),
              transaction.get(afterSnapshot.ref.firestore.collection(META_ADS_CONSENTS_COLLECTION).doc(userId)),
              transaction.get(afterSnapshot.ref.firestore
                .collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(userId)),
            ]);
            if (!latestServiceSnapshot.exists || latestAccountDeletionSnapshot.exists) return false;
            const latestService = latestServiceSnapshot.data() || {};
            const latestConsent = latestConsentSnapshot.exists ? latestConsentSnapshot.data() || {} : {};
            const claimAtMs = latestService.metaCapiPurchaseClaimedAt?.toMillis?.() || 0;
            return latestService.paymentStatus === 'paid'
              && hasCurrentMetaAdsConsent(latestService, latestConsent)
              && latestService.metaCapiPurchaseStatus === 'sending'
              && claimAtMs > 0
              && Date.now() - claimAtMs < 5 * 60 * 1000;
          }),
        });
        await afterSnapshot.ref.set(result.sent
          ? {
            ...attributionCleanup,
            metaCapiPurchaseStatus: 'sent',
            metaCapiPurchaseEventId: result.eventId,
            metaCapiPurchaseSentAt: FieldValue.serverTimestamp(),
            metaCapiPurchaseClaimedAt: FieldValue.delete(),
          }
          : {
            ...attributionCleanup,
            metaCapiPurchaseStatus: `skipped_${result.reason}`,
            metaCapiPurchaseClaimedAt: FieldValue.delete(),
          }, { merge: true });
      } catch (error) {
        await afterSnapshot.ref.set({
          metaCapiPurchaseStatus: FieldValue.delete(),
          metaCapiPurchaseClaimedAt: FieldValue.delete(),
        }, { merge: true }).catch(() => {});
        throw error;
      }
      return;
    }

    const terminalCheckout = ['failed', 'expired'].includes(String(eventAfter.checkoutSessionStatus || '').toLowerCase())
      || eventAfter.paymentStatus === 'failed';
    if (!terminalCheckout) return;
    const currentSnapshot = await afterSnapshot.ref.get();
    if (!currentSnapshot.exists) return;
    const current = currentSnapshot.data() || {};
    if (eventAfter.checkoutAttempt != null && Number(current.checkoutAttempt) !== Number(eventAfter.checkoutAttempt)
      || !(['failed', 'expired'].includes(String(current.checkoutSessionStatus || '').toLowerCase())
        || current.paymentStatus === 'failed')
      || (!current.metaFbp && !current.metaFbc && !current.metaAttributionExpiresAt)) return;
    await afterSnapshot.ref.set(attributionCleanup, { merge: true });
  },
);

export const purgeExpiredApplicationConciergeMetaAttribution = onSchedule(
  {
    schedule: '41 * * * *',
    timeZone: 'Europe/Zurich',
    region: 'europe-west6',
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async () => {
    const firestore = getAdminDb();
    let deleted = 0;
    const nowMs = Date.now();
    for (let pass = 0; pass < 10; pass += 1) {
      const snapshot = await firestore.collection('application_concierge_services')
        .where('metaAttributionExpiresAt', '<=', new Date(nowMs))
        .limit(450)
        .get();
      if (!snapshot.size) break;
      for (const serviceSnapshot of snapshot.docs) {
        const wasDeleted = await firestore.runTransaction(async (transaction) => {
          const currentSnapshot = await transaction.get(serviceSnapshot.ref);
          if (!currentSnapshot.exists) return false;
          const service = currentSnapshot.data() || {};
          const currentExpiresAt = service.metaAttributionExpiresAt?.toMillis?.();
          if (!currentExpiresAt || currentExpiresAt > nowMs) return false;
          transaction.set(serviceSnapshot.ref, {
            metaFbp: FieldValue.delete(),
            metaFbc: FieldValue.delete(),
            metaEventSourceUrl: FieldValue.delete(),
            metaAttributionExpiresAt: FieldValue.delete(),
          }, { merge: true });
          return true;
        });
        if (wasDeleted) deleted += 1;
      }
      if (snapshot.size < 450) break;
    }
    if (deleted) console.info('[purgeExpiredApplicationConciergeMetaAttribution] cleared records:', deleted);
  },
);

// Automated second half of the assisted application (owner decisions
// 2026-09-30, RC flag ASSISTED_APPLICATION_AUTOMATION, default off): a CV
// that passes the type check starts the flow, which dispatches the GitHub
// Actions agent (Codex Luna Max) with the order id only.
export const startAssistedApplicationAutomation = onDocumentWritten(
  // retry: an order whose salary estimate could not be read yet is retried, not started without it.
  { region: 'europe-west6', memory: '256MiB', retry: true, document: 'assisted_applications/{orderId}' },
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    // Every order of a published job carries its salary estimate, whatever path created it: the
    // platform answers the salary expectation with its maximum (owner decision 2026-11-09).
    // A transient failure throws out of the handler: the event is retried (retry: true) and the draft is
    // not started without the salary fact; the start below is idempotent across retries.
    const { order, salary } = await orderWithSalaryEstimate({
      order: after.data(),
      write: (patch) => after.ref.set(patch, { merge: true }),
    });
    if (salary) console.log('[startAssistedApplicationAutomation] salary estimate', event.params.orderId, salary);
    try {
      // The order with the estimate just written, not the stale snapshot of this event.
      const result = await maybeStartAutomation(before, order, event.params.orderId, {
        db: getAdminDb(),
        runEffect: (context) => runAutomationEffect(context),
        ensureAlias: (args) => ensureOrderAlias(args),
      });
      if (result.started) console.log('[startAssistedApplicationAutomation] started', event.params.orderId);
    } catch (error) {
      console.error('[startAssistedApplicationAutomation]', event.params.orderId, error instanceof Error ? error.message : String(error));
    }
  },
);

// A CV uploaded for the one-off assisted application enriches the same
// private user profile used by the 30-day concierge. The original file stays
// in the existing private storage namespace; only a safe profile projection
// is shared between the two flows.
export const enrichAssistedApplicationProfile = onDocumentWritten(
  // 512MiB holds the text of a CV of 20 MB: measured with the whole bundle, about 250 MB at the peak.
  { region: 'europe-west6', memory: '512MiB', timeoutSeconds: 120, document: 'assisted_applications/{orderId}' },
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const data = after.data() || {};
    // The links given with the CV stay in the profile for the next order (lib/candidateLinks.js).
    // (A purge sets them to null: that is the order's retention, not the candidate's wish.)
    if (data.billingMode !== 'application_concierge' && data.userId && Array.isArray(data.candidateLinks)
      && candidateLinksHash(data.candidateLinks) !== candidateLinksHash(before?.candidateLinks)) {
      await saveCandidateLinksToProfile({ db: getAdminDb(), userId: data.userId, links: data.candidateLinks })
        .catch((error) => console.error('[enrichAssistedApplicationProfile] links', event.params.orderId, error instanceof Error ? error.name : 'unknown_error'));
    }
    if (data.billingMode === 'application_concierge'
      || !data.cvStorageKey || data.cvStorageKey === before?.cvStorageKey) return;
    try {
      const db = getAdminDb();
      const enableDefault = data.candidateProposalEmailDefault === true
        && importableApplicationCv(data, data.userId, event.params.orderId);
      if (enableDefault && await authorizeProfileApplicationImport({ db, userId: data.userId })) {
        await setCandidateProposalEmail({
          db, userId: data.userId, enabled: true, locale: data.locale, onlyIfUnset: true,
        });
      }
      // A reused CV already has a canonical profile source.
      if (data.cvProfileSourcePreserved === true) return;
      const result = await enrichCandidateProfileFromCv({
        db,
        userId: data.userId,
        sourceId: event.params.orderId,
        sourceType: 'assisted_application',
        cvStorageKey: data.cvStorageKey,
        applicantEmail: data.applicantEmail || data.customerEmail || '',
        uploadedAt: data.cvUploadedAt || null,
      });
      if (data.userId) await backfillAuthorizedApplicationCv({ db, userId: data.userId });
      console.log('[enrichAssistedApplicationProfile]', event.params.orderId, result.status);
    } catch (error) {
      console.error('[enrichAssistedApplicationProfile]', event.params.orderId, error instanceof Error ? error.message : String(error));
    }
  },
);

// A deployed parser upgrade can refresh the signed-in owner's existing CV
// projection without re-running concierge matching or changing an application.
export const refreshCandidateCvProfile = onCall(
  { region: 'europe-west6', memory: '512MiB', timeoutSeconds: 120 },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    try {
      const result = await refreshCandidateCvProfileRecord({ db: getAdminDb(), userId });
      return result;
    } catch (error) {
      console.error('[refreshCandidateCvProfile]', error instanceof Error ? error.name : 'unknown_error');
      throw new HttpsError('internal', 'cv_profile_refresh_failed');
    }
  },
);

// Candidates may add their own private CV from the job matcher. Storage rules
// permit only a small create under the caller's UID; this callable validates
// both the private object key and its actual file signature before parsing it.
export const processCandidateCvProfileUpload = onCall(
  { region: 'europe-west6', memory: '1GiB', concurrency: 1, maxInstances: 2, timeoutSeconds: 180 },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    try {
      const result = await processCandidateProfileCvUpload({
        db: getAdminDb(),
        userId,
        storageKey: request.data?.storageKey,
        sourceId: request.data?.sourceId,
        fileName: request.data?.fileName,
      });
      return { status: result.status, parserVersion: result.parserVersion };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'candidate_cv_managed_by_another_service') {
        throw new HttpsError('failed-precondition', code);
      }
      if (['invalid_candidate_cv_upload', 'candidate_cv_file_too_large', 'candidate_cv_file_empty', 'candidate_cv_file_is_program'].includes(code)) {
        throw new HttpsError('invalid-argument', code);
      }
      console.error('[processCandidateCvProfileUpload]', error instanceof Error ? error.name : 'unknown_error');
      throw new HttpsError('internal', 'candidate_cv_processing_failed');
    }
  },
);

// Reuse the signed-in owner's private profile CV for one paid application.
// The callable copies it into that order's own retention folder after checking
// ownership, payment, the mandate and the still-open upload step.
export const reuseCandidateProfileCvForAssistedApplication = onCall(
  { region: 'europe-west6', memory: '512MiB', timeoutSeconds: 60 },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    try {
      return await copyProfileCvToAssistedApplication({
        db: getAdminDb(),
        userId,
        orderId: request.data?.orderId,
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'invalid_assisted_application_order_id') {
        throw new HttpsError('invalid-argument', code);
      }
      if (code === 'assisted_application_order_not_found') {
        throw new HttpsError('not-found', code);
      }
      if (code === 'assisted_application_not_owned') {
        throw new HttpsError('permission-denied', code);
      }
      if ([
        'assisted_application_payment_required',
        'assisted_application_consent_required',
        'assisted_application_intake_closed',
        'candidate_cv_profile_unavailable',
        'candidate_cv_source_unavailable',
        'candidate_cv_source_invalid',
        'candidate_cv_profile_changed',
      ].includes(code)) {
        throw new HttpsError('failed-precondition', code);
      }
      console.error('[reuseCandidateProfileCvForAssistedApplication]', error instanceof Error ? error.name : 'unknown_error');
      throw new HttpsError('internal', 'candidate_cv_reuse_failed');
    }
  },
);

export const discardCandidateCvProfileUpload = onCall(
  { region: 'europe-west6', memory: '256MiB' },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    try {
      return await discardCandidateProfileCvUpload({
        db: getAdminDb(),
        userId,
        sourceId: request.data?.sourceId,
      });
    } catch (error) {
      console.error('[discardCandidateCvProfileUpload]', error instanceof Error ? error.name : 'unknown_error');
      throw new HttpsError('internal', 'candidate_cv_cleanup_failed');
    }
  },
);

// The signed-in owner can keep a reusable skill list separate from the parser's
// suggestions. Firestore rules expose it read-only; writes stay server-owned.
export const saveCandidateJobProfileSkills = onCall(
  { region: 'europe-west6', memory: '256MiB' },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    const input = request.data?.skills;
    if (!Array.isArray(input) || !input.every((value) => typeof value === 'string')) throw new HttpsError('invalid-argument', 'invalid_candidate_skills');
    const skills = distinctSkills(input);
    // Refused whole, never cut: the page keeps the text and says why (functions/src/lib/candidateSkills.js).
    if (candidateSkillsProblem(skills)) throw new HttpsError('invalid-argument', 'invalid_candidate_skills');
    await getAdminDb().collection('candidate_job_profiles').doc(userId).set({
      userId,
      skills,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { saved: true, count: skills.length };
  },
);

export const importAssistedApplicationCv = onCall(
  // 512MiB: a CV of up to 20 MB (lib/uploadedFileType.js) is read whole, on top of the 190 MB of the bundle.
  { region: 'europe-west6', memory: '512MiB', timeoutSeconds: 60 },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    try {
      const db = getAdminDb();
      if (request.data?.consentVersion !== PROFILE_APPLICATION_IMPORT_VERSION
        || !await authorizeProfileApplicationImport({ db, userId })) return { status: 'unavailable', importedAnswers: 0 };
      const result = await backfillAuthorizedApplicationCv({ db, userId });
      const answers = await importVerifiedProfileAnswers({ db, userId });
      return { ...result, importedAnswers: answers.imported };
    } catch (error) {
      console.error('[importAssistedApplicationCv]', error instanceof Error ? error.name : 'unknown_error');
      throw new HttpsError('internal', 'candidate_cv_import_failed');
    }
  },
);

export const deleteCandidateApplicationProfileData = onCall(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 60 },
  async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in is required.');
    return deleteCandidateApplicationProfile({ db: getAdminDb(), userId: request.auth.uid });
  },
);

export const editCandidateCvData = onCall(
  { region: 'europe-west6', memory: '256MiB' },
  async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in is required.');
    return editCandidateCvFields({
      db: getAdminDb(), userId: request.auth.uid, action: request.data?.action,
      field: request.data?.field, value: request.data?.value, memberId: request.data?.memberId,
    });
  },
);

export const editCandidateProfileAnswer = onCall(
  { region: 'europe-west6', memory: '256MiB' },
  async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in is required.');
    return updateConfirmedProfileAnswer({
      db: getAdminDb(), userId: request.auth.uid,
      key: request.data?.key, action: request.data?.action, answer: request.data?.answer,
    });
  },
);

export const saveCandidateCvFile = onCall(
  // 512MiB: as importAssistedApplicationCv.
  { region: 'europe-west6', memory: '512MiB', timeoutSeconds: 60 },
  async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in is required.');
    return saveCandidateProfileFile({
      db: getAdminDb(), userId: request.auth.uid,
      fileId: request.data?.fileId, fileName: request.data?.fileName,
    });
  },
);

export const downloadCandidateImportedCv = onCall(
  // 512MiB and 120 s: a CV of 20 MB leaves as 27 MB of base64 (about 320 MB at the peak), to a phone that may be slow.
  { region: 'europe-west6', memory: '512MiB', timeoutSeconds: 120 },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    try {
      return await downloadImportedProfileCv({ db: getAdminDb(), userId });
    } catch (error) {
      console.error('[downloadCandidateImportedCv]', error instanceof Error ? error.name : 'unknown_error');
      throw new HttpsError('internal', 'candidate_cv_download_failed');
    }
  },
);

export const deleteCandidateImportedCv = onCall(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 60 },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    try {
      return await deleteImportedProfileCv({ db: getAdminDb(), userId });
    } catch (error) {
      console.error('[deleteCandidateImportedCv]', error instanceof Error ? error.name : 'unknown_error');
      throw new HttpsError('internal', 'candidate_cv_delete_failed');
    }
  },
);

export const deleteCandidateCvProfile = onCall(
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 60 },
  async (request) => {
    const userId = request.auth?.uid;
    if (!userId) throw new HttpsError('unauthenticated', 'Sign in is required.');
    try {
      const result = await deleteCandidateProfileCv({ db: getAdminDb(), userId });
      if (!result.deleted && result.reason === 'managed_by_another_service') {
        throw new HttpsError('failed-precondition', 'candidate_cv_managed_by_another_service');
      }
      return result;
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      console.error('[deleteCandidateCvProfile]', error instanceof Error ? error.name : 'unknown_error');
      throw new HttpsError('internal', 'candidate_cv_delete_failed');
    }
  },
);

// Uploading a CV starts the candidate-specific workflow: enrich the private
// profile, then scan the published Swiss job index and create explainable
// proposals. Every proposal remains pending until the candidate accepts it.
export const declineCandidateProposal = onCall(
  { region: 'europe-west6', memory: '256MiB' },
  async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in is required.');
    return declineCandidateApplicationProposal({
      db: getAdminDb(), userId: request.auth.uid, proposalId: request.data?.proposalId,
    });
  },
);

export const updateCandidateProposalEmail = onCall(
  { region: 'europe-west6', memory: '256MiB' },
  async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in is required.');
    if (typeof request.data?.enabled !== 'boolean') throw new HttpsError('invalid-argument', 'Invalid preference.');
    return setCandidateProposalEmail({
      db: getAdminDb(), userId: request.auth.uid, enabled: request.data.enabled, locale: request.data.locale,
    });
  },
);

export const candidateProposalUnsubscribe = onRequest(
  { region: 'europe-west6', memory: '256MiB' },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    const result = await unsubscribeCandidateProposalEmail({
      db: getAdminDb(), method: req.method, token: req.query.token, locale: req.query.lang,
    });
    res.status(result.status).type('html').send(`<!doctype html><html><head><meta charset="utf-8"></head><body>${result.html}</body></html>`);
  },
);

export const refreshCandidateProposals = onSchedule(
  { region: 'europe-west6', schedule: CANDIDATE_PROPOSAL_SCHEDULE, timeZone: CANDIDATE_PROPOSAL_TIME_ZONE,
    memory: '512MiB', timeoutSeconds: 540, retryCount: 2 },
  async event => {
    const db = getAdminDb();
    const scheduledAt = Date.parse(event.scheduleTime);
    if (!Number.isFinite(scheduledAt)) throw new Error('candidate_proposal_invalid_schedule');
    const stats = await queueCandidateApplicationProposals({ db, scheduledAt });
    console.log('[refreshCandidateProposals]', stats);
    if (stats.failed) throw new Error('candidate_proposal_refresh_incomplete');
  },
);

export const dispatchCandidateProposalRefreshOutbox = onSchedule(
  { region: 'europe-west6', schedule: 'every 5 minutes', timeZone: CANDIDATE_PROPOSAL_TIME_ZONE,
    memory: '512MiB', timeoutSeconds: 540, retryCount: 2, concurrency: 1, maxInstances: 3 },
  async () => {
    const db = getAdminDb();
    const stats = await dispatchCandidateProposalRefreshBatch({
      db,
      deliver: args => sendCandidateProposalEmail({
        ...args, db,
        unsubscribeBase: 'https://europe-west6-frontaliere-ticino.cloudfunctions.net/candidateProposalUnsubscribe/',
      }),
    });
    console.log('[dispatchCandidateProposalRefreshOutbox]', stats);
  },
);

export const sweepApplicationConciergeEligibility = onSchedule(
  { region: 'europe-west6', schedule: '52 23 * * *', timeZone: 'Europe/Zurich', memory: '256MiB', timeoutSeconds: 300 },
  async () => { await purgeConciergeEligibility({ db: getAdminDb() }); },
);

export const processApplicationConciergeCv = onDocumentWritten(
  // Full-posting qualification parses the candidate PDF; isolate the memory-heavy
  // parser from concurrent service events instead of letting the default
  // second-generation concurrency exhaust the 512MiB container.
  { region: 'europe-west6', memory: '1GiB', concurrency: 1, timeoutSeconds: 540, document: 'application_concierge_services/{serviceId}' },
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const data = after.data() || {};
    const periodicRefresh = isFreshConciergeProposalRefreshRequest(before, data);
    if (!periodicRefresh && !shouldRunApplicationConciergeMatchingForServiceUpdate(before, data)) return;
    const matchingDeadlineMs = Date.now() + 480_000;
    try {
      const db = getAdminDb();
      if (periodicRefresh) {
        await runConciergeProposalRefresh({ db, serviceId: event.params.serviceId, requestId: data.proposalRefreshRequestId, deadlineMs: matchingDeadlineMs });
        return;
      }
      const cvChanged = data.cvStorageKey !== before?.cvStorageKey;
      if (cvChanged) {
        const profile = await enrichCandidateProfileFromCv({
          db,
          userId: data.userId,
          sourceId: event.params.serviceId,
          sourceType: 'application_concierge',
          cvStorageKey: data.cvStorageKey,
          applicantEmail: data.applicantEmail || data.customerEmail || '',
          uploadedAt: data.cvUploadedAt || null,
        });
        if (profile.status !== 'ready') {
          console.log('[processApplicationConciergeCv]', event.params.serviceId, profile.status);
          return;
        }
      }
      if (!cvChanged) {
        await queueConciergeMatchingRefresh({ db, serviceId: event.params.serviceId });
        return;
      }
      const matching = await runConciergeMatchingWithLease({ db, serviceId: event.params.serviceId, deadlineMs: matchingDeadlineMs });
      console.log('[processApplicationConciergeCv]', event.params.serviceId, matching.status, matching.proposals ?? 0);
    } catch (error) {
      console.error('[processApplicationConciergeCv]', event.params.serviceId, error instanceof Error ? error.message : String(error));
    }
  },
);

// Candidate-scoped direct answers are shared profile evidence; a changed
// verified answer ledger queues each active concierge owned by that candidate.
export const refreshConciergeMatchesAfterCandidateAnswers = onDocumentWritten(
  { region: 'europe-west6', memory: '256MiB', document: 'user_cv_profiles/{userId}' },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() || {} : null;
    const after = event.data?.after?.exists ? event.data.after.data() || {} : null;
    try {
      if (hasProfileImportAuthorization(after)
        && after.applicationQuestionAnswersUpdatedAt !== before?.applicationQuestionAnswersUpdatedAt) {
        await importVerifiedProfileAnswers({ db: getAdminDb(), userId: event.params.userId });
      }
      await queueConciergeMatchesForCandidateAnswerUpdate({
        db: getAdminDb(), userId: event.params.userId, before, after, eventTime: event.time,
      });
    } catch (error) {
      console.error('[refreshConciergeMatchesAfterCandidateAnswers]', error instanceof Error ? error.name : 'unknown_error');
    }
  },
);

// A submitted letter becomes preference evidence only after its accepted
// application, fact check and durable send receipt are all verified.
export const refreshConciergeMatchesAfterSubmittedApplication = onDocumentWritten(
  { region: 'europe-west6', memory: '256MiB', document: 'assisted_applications/{orderId}' },
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const beforeData = event.data?.before?.exists ? event.data.before.data() || {} : {};
    const afterData = after.data() || {};
    if (afterData.billingMode !== 'application_concierge'
      || (beforeData.submissionStatus === afterData.submissionStatus
        && beforeData.automationState === afterData.automationState)) return;
    try {
      await queueSubmittedConciergeLetterFeedback({ db: getAdminDb(), orderId: event.params.orderId });
    } catch (error) {
      console.error('[refreshConciergeMatchesAfterSubmittedApplication]', error instanceof Error ? error.name : 'unknown_error');
    }
  },
);

// The portal can persist send proof before or after the child order mirrors
// the submitted state, so both writes call the same idempotent verification.
export const refreshConciergeMatchesAfterLetterProof = onDocumentWritten(
  { region: 'europe-west6', memory: '256MiB', document: 'assisted_applications/{orderId}/ai_drafts/{draftId}' },
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists || event.params.draftId !== 'current') return;
    const draft = after.data() || {};
    if (!Number(draft.sent?.at) || !draft.sent?.letterKey) return;
    try {
      await queueSubmittedConciergeLetterFeedback({ db: getAdminDb(), orderId: event.params.orderId });
    } catch (error) {
      console.error('[refreshConciergeMatchesAfterLetterProof]', error instanceof Error ? error.name : 'unknown_error');
    }
  },
);

// The agent reports each outcome (draft ready, sent, handoff, closed ad…) as
// one document; this applies it to the flow exactly once.
// 512 MiB: 256 MiB ran out ("Memory limit of 256 MiB exceeded with 265 MiB used", 26-27/11) and an OOM here loses the
// runner's event or a dispatch the sweep had just recorded. Loading index.js alone is ~120 MiB resident.
export const applyAssistedApplicationRunnerEvent = onDocumentCreated(
  { region: 'europe-west6', memory: '512MiB', document: 'assisted_applications/{orderId}/automation_events/{eventId}' },
  async (event) => {
    const snapshot = event.data;
    if (!snapshot) return;
    try {
      const result = await handleRunnerEvent({
        db: getAdminDb(),
        orderId: event.params.orderId,
        eventRef: snapshot.ref,
        data: snapshot.data(),
        runEffect: (context) => runAutomationEffect(context),
      });
      console.log('[applyAssistedApplicationRunnerEvent]', event.params.orderId, result.ok ? 'applied' : result.ignored);
    } catch (error) {
      console.error('[applyAssistedApplicationRunnerEvent]', event.params.orderId, error instanceof Error ? error.message : String(error));
    }
  },
);

// Clocks of the flow (1 h owner review, 12 h candidate review, reminders)
// and the watchdog of runs that never reported back.
export const sweepAssistedApplicationAutomation = onSchedule(
  // 120 s: before a reminder to a candidate the sweep looks at the ad (up to POSTING_LOOK_MS for each).
  { region: 'europe-west6', schedule: 'every 5 minutes', timeZone: 'Europe/Zurich', memory: '512MiB', timeoutSeconds: 120 },
  async () => {
    try {
      const summary = await runAutomationSweep({
        db: getAdminDb(),
        runEffect: (context) => runAutomationEffect(context),
        postingClosed: postingClosureForOrder,
        extractCandidateReply: (request) => codexStructured(request),
      });
      if (summary.ticks || summary.redispatched || summary.portalRetries || summary.timedOut || summary.failed || summary.refunds || summary.receiptsReconciled || summary.employerWithdrawals || summary.staleArchived) {
        console.log('[sweepAssistedApplicationAutomation]', summary);
      }
    } catch (error) {
      console.error('[sweepAssistedApplicationAutomation]', error instanceof Error ? error.message : String(error));
    }
  },
);

// Fase 2: the customer's reply to valerie@ — the files it carries and the facts it
// states — handed over raw by the Cloudflare Email Worker (x-stop-secret gate,
// as outreachStopReply). 1GiB and 300 s: a message of up to 25 MB is read whole,
// its photos may become a PDF, and the last document given may restart the flow.
export const assistedApplicationEmailCv = onRequest(
  { region: 'europe-west6', memory: '1GiB', timeoutSeconds: 300, cors: false },
  async (req, res) => {
    try {
      const { newsletterSecret } = await getNewsletterSecrets();
      const { status, body } = await handleAssistedApplicationEmailCv(req, {
        db: getAdminDb(),
        bucket: getAssistedApplicationStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET),
        secret: newsletterSecret,
        isEnabled: (orderId) => isAutomationEnabledFor(orderId),
        runEffect: (context) => runAutomationEffect(context),
      });
      // Outcome codes and counts only, never the sender, the order or a file's name: the dropped replies are visible too.
      console.log('[assistedApplicationEmailCv]', JSON.stringify({ matched: Boolean(body.matched), reason: body.reason || null, cv: body.cv || null, reply: body.reply || null, files: body.files || null }));
      res.status(status).json(body);
    } catch (error) {
      console.error('[assistedApplicationEmailCv]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// ...then the facts of the reply are read by Codex, checked against its own words
// and applied to the order; the automation restarts from them. Retried on failure.
export const processAssistedApplicationCandidateReplyMessage = onDocumentCreated(
  { region: 'europe-west6', document: 'assisted_applications/{orderId}/candidate_replies/{replyId}', memory: '512MiB', timeoutSeconds: 540, retry: true },
  async (event) => {
    if (event.data?.data()?.status !== 'received') return;
    const { orderId, replyId } = event.params;
    const result = await processAssistedApplicationCandidateReply({
      db: getAdminDb(),
      orderId,
      replyId,
      extract: (request) => codexStructured(request),
      regenerate: ({ db, nowMs }) => applyAutomationEvent({
        db, orderId, event: { type: 'owner_regenerate' }, actor: 'candidate_email_reply', runEffect: (context) => runAutomationEffect(context), nowMs,
      }),
      start: async ({ db, nowMs }) => ((await isAutomationEnabledFor(orderId))
        ? startAutomation({ db, orderId, runEffect: (context) => runAutomationEffect(context), nowMs, reason: 'candidate_email_reply', ensureAlias: (args) => ensureOrderAlias(args) })
        : { ok: true, skipped: 'automation_disabled' }),
    });
    if (!result.skipped) console.log('[processAssistedApplicationCandidateReplyMessage]', JSON.stringify({ applied: result.applied || [], restarted: result.restarted || null, failed: Boolean(result.failed) }));
  },
);

// Employer messages on the order aliases (c-…@candidature.frontaliereticino.ch),
// handed over raw by the Email Worker: classified by Codex, stored encrypted,
// forwarded to the candidate with Reply-To set to the recruiter.
export const assistedApplicationInbound = onRequest(
  { region: 'europe-west6', memory: '512MiB', timeoutSeconds: 60, cors: false },
  async (req, res) => {
    try {
      const { newsletterSecret } = await getNewsletterSecrets();
      // Stores the message and answers at once: the Worker waits for this answer.
      const { status, body } = await handleAssistedApplicationInbound(req, {
        db: getAdminDb(),
        bucket: getAssistedApplicationStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET),
        secret: newsletterSecret,
        runKey: await getRemoteConfigValue('ASSISTED_APPLICATION_RUN_KEY'),
        readOutbound: async id => readMailerooOutboundMessage(id, await getRemoteConfigValue('MAILEROO_ACCOUNT_API_KEY')),
      });
      if (body.matched) console.log('[assistedApplicationInbound] employer message accepted');
      res.status(status).json(body);
    } catch (error) {
      console.error('[assistedApplicationInbound]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// ...then classified by Codex and forwarded to the candidate, retried on failure.
export const processAssistedApplicationInboundMessage = onDocumentCreated(
  { region: 'europe-west6', document: 'assisted_applications/{orderId}/inbox/{messageId}', memory: '512MiB', timeoutSeconds: 540, retry: true },
  async (event) => {
    if (event.data?.data()?.status !== 'received') return;
    await bridgeEmailCascadeCredentialsToEnv();
    const result = await processAssistedApplicationInbound({
      db: getAdminDb(),
      bucket: getAssistedApplicationStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET),
      orderId: event.params.orderId,
      messageId: event.params.messageId,
      runKey: await getRemoteConfigValue('ASSISTED_APPLICATION_RUN_KEY'),
      classify: (request) => codexStructured(request),
      sendCascade: (emails, options) => sendAssistedApplicationCascade(emails, options),
      // An acknowledgement or a reply settles a submission of unknown outcome.
      runEffect: (context) => runAutomationEffect(context),
    });
    if (!result.skipped) console.log('[processAssistedApplicationInboundMessage]', result.category, result.forwarded);
  },
);

// A message on a candidate's own address that two or more of their orders could own
// (assistedApplicationInboundMatch.js): forwarded to the candidate as it is, then it
// waits in the queue «da abbinare» of the panel. Nothing else changes by itself.
export const processAssistedApplicationUnmatchedMessage = onDocumentCreated(
  { region: 'europe-west6', document: 'assisted_application_unmatched_mail/{messageId}', memory: '512MiB', timeoutSeconds: 120 },
  async (event) => {
    await bridgeEmailCascadeCredentialsToEnv();
    const result = await forwardUnmatchedInbound({
      db: getAdminDb(),
      bucket: getAssistedApplicationStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET),
      messageId: event.params.messageId,
      runKey: await getRemoteConfigValue('ASSISTED_APPLICATION_RUN_KEY'),
      sendCascade: (emails, options) => sendAssistedApplicationCascade(emails, options),
    });
    // A definite rejection is retried by the sweep below (same limits as an order's message).
    if (!result.skipped) console.log('[processAssistedApplicationUnmatchedMessage]', result.forwarded);
  },
);

// Retry only employer-message forwards that all providers definitively rejected.
// The per-message lease quarantines outcomes interrupted after a provider call.
export const sweepAssistedApplicationInboundForwards = onSchedule(
  { region: 'europe-west6', schedule: 'every 5 minutes', timeZone: 'Europe/Zurich', memory: '512MiB', timeoutSeconds: 540 },
  async () => {
    try {
      await bridgeEmailCascadeCredentialsToEnv();
      const summary = await runAssistedApplicationInboundForwardSweep({
        db: getAdminDb(),
        bucket: getAssistedApplicationStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET),
        runKey: await getRemoteConfigValue('ASSISTED_APPLICATION_RUN_KEY'),
        sendCascade: (emails, options) => sendAssistedApplicationCascade(emails, options),
      });
      console.log('[sweepAssistedApplicationInboundForwards]', JSON.stringify({ scanned: summary.scanned, attempted: summary.attempted }));
    } catch (error) {
      console.error('[sweepAssistedApplicationInboundForwards]', error instanceof Error ? error.message : String(error));
    }
  },
);

// Candidate review page API (signed link from the review e-mails, no login).
export const assistedApplicationReview = onRequest(
  // 1GiB and 300 s: a file of 20 MB is 27 MB of base64 in the request (lib/uploadedFileType.js), a phone sends it
  // slowly, a photo is decoded to be reduced, and the paper packet holds up to 48 MB of files.
  { region: 'europe-west6', memory: '1GiB', timeoutSeconds: 300, cors: true },
  async (req, res) => {
    try {
      // JSON, or an editable Word copy as a download (file=letter.docx|cv.docx).
      sendReviewResponse(res, await handleAssistedApplicationReview(req, {
        db: getAdminDb(),
        bucket: getAssistedApplicationStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET),
        runEffect: (context) => runAutomationEffect(context),
        signUrl: (key) => resolveAssistedApplicationFileLink(key),
        checkAnswers: (input) => checkAssistedApplicationAnswers(input),
        requireAnswerContracts: req.method === 'POST' ? await answerContractRequired(getRemoteConfigValue) : false,
        // The candidate's own free-text answers, offered again on a compatible question: off unless Remote Config says on.
        answerMemory: await answerMemoryEnabled(getRemoteConfigValue),
        // A follow-up the candidate sends right away (af1 link).
        sendCascade: async (emails, options) => {
          await bridgeEmailCascadeCredentialsToEnv();
          return sendAssistedApplicationCascade(emails, options);
        },
      }));
    } catch (error) {
      console.error('[assistedApplicationReview]', error instanceof Error ? error.message : String(error));
      res.status(500).json({ ok: false, error: 'internal_error' });
    }
  },
);

// Follow-ups of the applications sent by e-mail (day 7 and 14, 12 h for the
// candidate to stop them), behind the automation flag.
export const sweepAssistedApplicationFollowups = onSchedule(
  { region: 'europe-west6', schedule: 'every 30 minutes', timeZone: 'Europe/Zurich', memory: '512MiB', timeoutSeconds: 540 },
  async () => {
    try {
      await bridgeEmailCascadeCredentialsToEnv();
      const summary = await runFollowupSweep({
        db: getAdminDb(),
        codex: (request) => codexStructured(request),
        sendCascade: (emails, options) => sendAssistedApplicationCascade(emails, options),
        // Advisory style check of the follow-ups: "off" unless Remote Config says "shadow" or "on".
        readStyleMode: async () => styleLintMode({ [STYLE_LINT_KEY]: await getRemoteConfigValue(STYLE_LINT_KEY) }),
      });
      if (summary.processed) console.log('[sweepAssistedApplicationFollowups]', JSON.stringify(summary.results));
    } catch (error) {
      console.error('[sweepAssistedApplicationFollowups]', error instanceof Error ? error.message : String(error));
    }
    // The self-check of the PDF renderer rides on this function (512MiB, as the
    // endpoints that rebuild the PDFs): once a day, after each deploy or flip of
    // the switch and at every run while it fails (rendererCheckDue), whatever the
    // automation flag says, and never at the sweep's expense.
    try {
      const check = await runRendererCheck({ db: getAdminDb() });
      if (check?.status === 'failed') console.error('[sweepAssistedApplicationFollowups] PDF renderer failed', JSON.stringify(check));
      else if (check) console.log('[sweepAssistedApplicationFollowups] PDF renderer', JSON.stringify(check));
    } catch (error) {
      console.error('[sweepAssistedApplicationFollowups] PDF renderer check', error instanceof Error ? error.message : String(error));
    }
  },
);

// An interview invitation on the order alias: the candidate gets the
// interview prep pack (career-ops modes/interview-prep.md), once per order.
// On the write that marks an interview invitation processed (the inbound
// trigger classifies it after the message is stored).
// Retried on failure: prepareInterviewPack releases its claim before throwing.
export const prepareAssistedApplicationInterview = onDocumentWritten(
  { region: 'europe-west6', document: 'assisted_applications/{orderId}/inbox/{messageId}', memory: '512MiB', timeoutSeconds: 540, retry: true },
  async (event) => {
    if (!isNewlyProcessedInterviewInvite(event.data?.before?.data(), event.data?.after?.data())) return;
    try {
      await bridgeEmailCascadeCredentialsToEnv();
      const result = await prepareInterviewPack({
        db: getAdminDb(),
        orderId: event.params.orderId,
        messageId: event.params.messageId,
        codex: (request) => codexStructured(request),
        sendCascade: (emails, options) => sendAssistedApplicationCascade(emails, options),
      });
      console.log('[prepareAssistedApplicationInterview]', event.params.orderId, JSON.stringify(result));
    } catch (error) {
      console.error('[prepareAssistedApplicationInterview]', error instanceof Error ? error.message : String(error));
      throw error;
    }
  },
);

// Backstop for the trigger above (intro missed in the last 72 h) plus the
// single 48 h "I still need your CV" reminder.
export const sweepAssistedApplicationNotifications = onSchedule(
  { region: 'europe-west6', schedule: '54 * * * *', timeZone: 'Europe/Zurich', memory: '256MiB' },
  async () => {
    try {
      const summary = await runAssistedApplicationNotificationSweep({ db: getAdminDb() });
      await sweepConciergePaidNotifications({ db: getAdminDb() });
      if (summary.intros > 0 || summary.reminders > 0 || summary.failed > 0) {
        console.log('[sweepAssistedApplicationNotifications]', summary);
      }
    } catch (error) {
      console.error(
        '[sweepAssistedApplicationNotifications]',
        error instanceof Error ? error.message : String(error),
      );
    }
  },
);

// Recover unpaid assisted-application checkouts without sending a message
// until the provider and the public posting have both been checked. The
// workflow groups all eligible orders by user and is idempotent per reminder.
export const sweepAssistedApplicationPaymentRecovery = onSchedule(
  {
    region: 'europe-west6',
    schedule: '51 * * * *',
    timeZone: 'Europe/Zurich',
    memory: '512MiB',
    timeoutSeconds: 540,
  },
  async () => {
    try {
      const summary = await runAssistedApplicationPaymentRecoverySweep({ db: getAdminDb() });
      if (summary.sent || summary.regenerated || summary.promoted || summary.errors) {
        console.log('[sweepAssistedApplicationPaymentRecovery]', summary);
      }
    } catch (error) {
      console.error(
        '[sweepAssistedApplicationPaymentRecovery]',
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  },
);

// GDPR retention for the paid assisted-application CVs. The 90-day window is
// the same application-retention window already stated in the site's privacy
// policy; an explicit future talent-pool consent is preserved by the core job.
export const purgeAssistedApplicationFiles = onSchedule(
  { region: 'europe-west6', schedule: '0 1 * * *', timeZone: 'Europe/Zurich' },
  async () => {
    try {
      const result = await purgeExpiredAssistedApplicationFiles();
      if (result.purged > 0 || result.failed > 0) {
        console.log('[purgeAssistedApplicationFiles]', result);
      }
    } catch (error) {
      console.error(
        '[purgeAssistedApplicationFiles]',
        error instanceof Error ? error.message : String(error),
      );
    }
  },
);

// GDPR retention for application-intent consent/audit records. The expiry is
// written by the server; this daily job only deletes records whose explicit
// expiry is already demonstrably reached and remains retry-safe.
export const purgeApplicationIntents = onSchedule(
  { region: 'europe-west6', schedule: '55 0 * * *', timeZone: 'Europe/Zurich' },
  async () => {
    try {
      const result = await purgeExpiredApplicationIntents();
      if (result.purged > 0 || result.skipped > 0) {
        console.log('[purgeApplicationIntents]', result);
      }
    } catch (error) {
      console.error(
        '[purgeApplicationIntents]',
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  },
);

// Retention: remind publishers whose paid ad renews within 3 days, daily.
// Idempotent (renewalReminderSentAt) → one email per publisher per renewal.
export const sendPublisherRenewalReminders = onSchedule(
 { region: 'europe-west6', schedule: '5 1 * * *', timeZone: 'Europe/Zurich' },
 async () => {
 try {
 const sent = await sendRenewalReminders();
 if (sent > 0) console.log(`[sendPublisherRenewalReminders] sent ${sent} renewal reminder(s)`);
 } catch (error) {
 console.error('[sendPublisherRenewalReminders]', error instanceof Error ? error.message : String(error));
 }
 },
);

// Reaper: revert ads stuck in 'pending_payment' past the reap window (abandoned
// checkout) back to 'draft', daily. Backstop for a missed checkout.session.expired
// webhook. Guarded + idempotent (only touches docs still pending_payment).
export const reapPublisherPendingPayments = onSchedule(
 { region: 'europe-west6', schedule: '10 1 * * *', timeZone: 'Europe/Zurich' },
 async () => {
 try {
 const reverted = await reapStalePendingPayments();
 if (reverted > 0) console.log(`[reapPublisherPendingPayments] reverted ${reverted} stale pending ad(s)`);
 } catch (error) {
 console.error('[reapPublisherPendingPayments]', error instanceof Error ? error.message : String(error));
 }
 },
);

// Public-source collector for every configured plate-auction canton. A source
// that returns zero rows or errors is marked degraded and never purges the
// previous Firestore snapshot; this avoids publishing a false empty market
// during an upstream outage while keeping the full 26-canton health matrix.
// Timeout and memory are explicit: with the 2nd-gen defaults (60 s, 256 MiB)
// every run was cut off at BS, the 16'000-row PDF, from 2026-09-15 on — the
// sources after it (GR, SG, SH, SZ, TG, VS, ZH) kept their 09-15 snapshot and
// the SZ relay that the static collector relies on went stale. The same pass
// takes ~95 s on a GitHub runner.
// The schedule is fixed-time cron, not `every 6 hours`: that App Engine
// interval counts from the end of the previous attempt and moves when a deploy
// updates the job. On 2026-09-25 it attempted at 03:28 UTC and then not again
// before a manual run at 10:24, while FR, TI and SZ reach the static collector
// only through this relay (PLATE_AUCTION_API_RELAY_MAX_AGE_MS, 8 h). Four runs
// a day, the cap the registry declares, 30 min before each nominal slot of
// refresh-plate-auctions.yml (`17 */6 * * *`).
export const refreshPlateAuctions = onSchedule(
 { region: 'europe-west6', schedule: '47 5,11,17,23 * * *', timeZone: 'UTC', timeoutSeconds: 540, memory: '1GiB' },
 async () => {
 try {
 const result = await runPlateAuctionRefresh();
 console.log('[refreshPlateAuctions]', JSON.stringify(result));
 } catch (error) {
 console.error('[refreshPlateAuctions]', error instanceof Error ? error.message : String(error));
 }
 },
);

// GitHub's scheduled-dispatch queue has delayed the traffic collector by
// several hours. Cloud Scheduler owns the clock; the existing Actions workflow
// remains the single collector and keeps its manual/self-heal dispatch path.
export const dispatchTrafficCollection = onSchedule(
 { region: 'europe-west6', schedule: '0 * * * *', timeZone: 'UTC' },
 async (event) => {
  const result = await dispatchTrafficScheduler({ scheduledAt: event.scheduleTime });
  console.log('[dispatchTrafficCollection]', JSON.stringify(result));
 },
);

// Same move for the crawler wave: GitHub created the `0 9`/`0 21` scheduled
// runs of orchestrate-crawlers.yml hours late (non-round minutes were just as
// late, see orchestratorCronDispatch.js). Cloud Scheduler owns the one daily
// slot (21:00 UTC since 2026-12-05); the workflow keeps workflow_dispatch as
// its only entrypoint. Two retries
// cover a transient GitHub 5xx (a failed slot otherwise waits 24 h); they
// cannot start a second wave, because each slot owns a Firestore claim and a
// retry first looks up the slot's marked run (see orchestratorCronDispatch.js).
// minBackoffSeconds (60) must stay above CLAIM_LEASE_MS (45 s).
export const dispatchCrawlerOrchestrator = onSchedule(
 {
  region: 'europe-west6',
  schedule: ORCHESTRATOR_CLOUD_SCHEDULE,
  timeZone: 'UTC',
  retryCount: 2,
  minBackoffSeconds: 60,
 },
 async (event) => {
  const result = await dispatchScheduledOrchestrator({
    scheduledAt: event.scheduleTime,
    mode: process.env.CRAWLER_AUTHORITY_MODE,
    getDb: getAdminDb,
    configuration: {
      corpusCodeCommit: process.env.CRAWLER_AUTHORITY_CORPUS_COMMIT,
      siteCodeCommit: process.env.CRAWLER_AUTHORITY_SITE_COMMIT,
      windowMs: Number(process.env.CRAWLER_AUTHORITY_WINDOW_MS),
    },
  });
  console.log('[dispatchCrawlerOrchestrator]', JSON.stringify(result));
 },
);

// The primary job-alert slot used to be GitHub's `33 0 * * *`, which the
// scheduled-dispatch backlog created 6-10 hours late (30-day median 394 min,
// p90 492; last week 490-580 min). Cloud Scheduler fixes the send at 05:00 UTC;
// the native 12:07 UTC slot remains the same-day safety net. The shared claim
// and marked-run lookup prevent a retry from sending the primary slot twice.
export const dispatchJobAlerts = onSchedule(
 {
  region: 'europe-west6',
  schedule: JOB_ALERT_PRIMARY_CLOUD_SCHEDULE,
  timeZone: 'UTC',
  retryCount: 2,
  minBackoffSeconds: 60,
 },
 async (event) => {
  const result = await dispatchJobAlertsWorkflow({ scheduledAt: event.scheduleTime });
  console.log('[dispatchJobAlerts]', JSON.stringify(result));
 },
);

export const dispatchApplicationReadiness = onSchedule(
 {
  region: 'europe-west6',
  schedule: APPLICATION_READINESS_CLOUD_SCHEDULE,
  timeZone: 'UTC',
  retryCount: 2,
  minBackoffSeconds: 60,
 },
 async (event) => {
  const result = await dispatchApplicationReadinessWorkflow({ scheduledAt: event.scheduleTime });
  console.log('[dispatchApplicationReadiness]', JSON.stringify(result));
 },
);

// Same move for the GCP cost monitor: GitHub created the `23 7` scheduled run
// of monitor-gcp-costs.yml 5-6.5 hours late (see gcpCostMonitorDispatch.js).
// Cloud Scheduler dispatches it every 6 hours; the workflow keeps its native
// cron as an independent safety net. No claim and no retry: the monitor is
// idempotent (rolling 24-hour window, one stable-title issue) and the next
// slot is 6 hours away.
export const dispatchGcpCostMonitor = onSchedule(
 { region: 'europe-west6', schedule: GCP_COST_MONITOR_CLOUD_SCHEDULE, timeZone: 'UTC' },
 async (event) => {
  const result = await dispatchGcpCostMonitorWorkflow({ scheduledAt: event.scheduleTime });
  console.log('[dispatchGcpCostMonitor]', JSON.stringify(result));
 },
);

// GitHub's scheduled-dispatch queue is best-effort (4-5 ticks/day on these
// accounts). Cloud Scheduler owns one five-minute clock for the loop table.
// Most entries remain duplicate-safe dispatches; generator recovery slots use
// a Firestore claim shared with the corpus workflow's admission endpoint.
export const claimGenerationSlot = onRequest(
 {
  region: 'europe-west6',
  timeoutSeconds: 10,
  maxInstances: 2,
  concurrency: 2,
 },
 async (req, res) => {
  try {
   if (req.method !== 'POST') {
    res.status(405).json({ ok: false, reason: 'method_not_allowed' });
    return;
   }
   if (!allowGenerationClaimRequest(req)) {
    res.status(429).json({ ok: false, reason: 'rate_limited' });
    return;
   }
   const authorization = typeof req.get === 'function' ? req.get('authorization') : req.headers?.authorization;
   const token = typeof authorization === 'string' ? authorization.match(/^Bearer (.+)$/u)?.[1] : null;
   const claims = await verifyGithubActionsIdToken(token, { audience: GENERATION_SLOT_CLAIM_AUDIENCE });
   if (!claims) {
    res.status(401).json({ ok: false, reason: 'unauthorized' });
    return;
   }
   const result = await handleGenerationSlotClaimRequest(req, getAdminDb(), { claims });
   res.status(result.status).json(result.body);
  } catch {
   res.status(500).json({ ok: false, reason: 'claim_service_unavailable' });
  }
 },
);

export const claimDataPipelineLease = onRequest(
 {
  region: 'europe-west6',
  timeoutSeconds: 10,
  maxInstances: 2,
  concurrency: 2,
  cors: false,
 },
 (req, res) => handleDataPipelineLease(req, res, getAdminDb),
);

/**
 * Controllore automatico della cadenza del corpus: separato da `dispatchLoopClock`, un suo
 * guasto non ferma il loop clock. Default sicuro: il parametro Remote Config
 * `CADENCE_CONTROLLER_MODE` si rilegge dal template a ogni tick (`getTemplate()` di
 * firebase-admin, nessuna cache ne' `fetchAndActivate`); assente, vuoto o non valido vale
 * `off` e il tick non legge stato ne' PAT e non scrive niente. Accensione: `observe`, poi `on`.
 * Dipendenze (repo del corpus, chiave del PAT) composte in src/cadenceControllerDispatch.js.
 */
export const cadenceController = onSchedule(
 {
  region: 'europe-west6',
  schedule: CADENCE_CONTROLLER_CLOUD_SCHEDULE,
  timeZone: 'UTC',
  retryCount: 0,
 },
 async (event) => {
  try {
   const result = await dispatchCadenceController({
    scheduledAt: event.scheduleTime,
    getRemoteConfigClient: () => getRemoteConfig(ensureAdminApp()),
    getDb: getAdminDb,
   });
   console.log('[cadenceController]', JSON.stringify(result));
  } catch (error) {
   console.error('[cadenceController]', error instanceof Error ? error.message : 'cadence_controller_failed');
   throw error;
  }
 },
);

export const dispatchLoopClock = onSchedule(
 {
  region: 'europe-west6',
  schedule: LOOP_CLOCK_CLOUD_SCHEDULE,
  timeZone: 'UTC',
  retryCount: 0,
 },
 async (event) => {
  try {
   const result = await runLoopClock({
    scheduledAt: event.scheduleTime,
    getAdminDbImpl: getAdminDb,
    includeGenerationSlots: true,
    generationPaused: LOOP_CLOCK_GENERATION_PAUSED,
   });
   console.log('[dispatchLoopClock]', JSON.stringify(result));
  } catch (error) {
   const message = error instanceof Error ? error.message : 'loop_clock_dispatch_failed';
   console.error('[dispatchLoopClock]', message);
   if (error?.report) console.log('[dispatchLoopClock]', JSON.stringify(error.report));
   throw error;
  }
 },
);
