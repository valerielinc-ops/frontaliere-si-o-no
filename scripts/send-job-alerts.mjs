#!/usr/bin/env node
import { redactEmailAddresses } from '../functions/src/lib/redactEmails.js';
import { readJsonFile } from './lib/read-large-json.mjs';
import { renderEmailPreview } from '../functions/src/lib/emailPreview.js';
import { renderBrandJobCard } from '../functions/src/assistedApplicationEmailLayout.js';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { companyLogoKeyForJob } from './lib/company-logo-key.mjs';
/**
 * FRO-333: Send Job Alert emails to subscribed users.
 *
 * Reads active job alerts from Firestore, matches them against jobs still
 * present in the inventory window, and sends email notifications via the
 * multi-provider email cascade (Mailgun → Mailjet → Maileroo → Cloudflare → Resend).
 *
 * Retry mechanism: When all providers exhaust their daily quota and emails
 * fail, they are written to the Firestore `job_alert_retry_queue` collection.
 * On the next run (daily at 07:00 UTC), retries are processed FIRST to get
 * priority on fresh provider quota. Max 2 retries per email (3 total attempts).
 *
 * Environment variables:
 *   RESEND_API_KEY            — Resend API key
 *   GOOGLE_APPLICATION_CREDENTIALS — Firebase service account for Firestore
 *
 * Usage:
 *   node scripts/send-job-alerts.mjs [--dry-run]
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { peelDanglingClauseTail } from '../build-plugins/shared/clauseTail.mjs';
import {
  buildJobAlertFunnel,
  formatJobAlertBatchLine,
  formatJobAlertFunnelLines,
  formatJobAlertFunnelMarkdown,
  formatJobAlertProviderLine,
  writeJobAlertStepSummary,
} from './lib/job-alert-funnel.mjs';
import { nlNormLocale } from '../services/newsletter-template.mjs';
import {
  isApplicationConciergeRecommendation,
  pickNewsletterRecommendation,
  renderRecommendedBlock,
} from '../services/newsletter/recommendedBlock.mjs';
import { htmlToText } from '../functions/src/lib/mimeMessage.js';
import { renderEmailEngagementBanners } from '../functions/src/lib/emailEngagementBanners.js';
import {
  buildAlertProfile,
  mergeAlertSubscriberSignals,
  createAlertScorer,
  createJobFeatureCache,
  createJobFeatureStore,
  jobFirstSeenMs,
  partitionByGeoPreference,
  freshnessBoost,
  FRESHNESS_BOOST_48H_MS,
  GEO_PREFERENCE_MIN_LOCAL,
} from '../services/jobAlertMatching.mjs';
import { createTownMatcher } from '../services/jobAlertKeywordParts.mjs';
import { frenchTheCanton } from '../services/cantonList.ts';
import { getCantonDisplayName } from './lib/crawler-location-config.mjs';
import {
  buildApplicationIntentJobKey,
  compareApplicationIntentJobKeys,
  ALERT_APPLICATION_INTENT_BOOST,
} from '../services/applicationIntentRanking.mjs';
import {
  addZeroMatchPlanToSummary,
  classifyZeroMatchCause,
  createZeroMatchSummaryAccumulator,
  finalizeZeroMatchSummary,
} from './lib/job-alert-zero-match-diagnosis.mjs';
import {
  MATCHER_HEALTH_MAX_PROBES,
  buildMatcherHealthProbes,
  evaluateMatcherHealth,
  getMatcherHealthMonitorAction,
} from './lib/job-alert-matcher-health.mjs';
import { createCantonResolvers, AGGREGATE_KEY } from '../build-plugins/shared/cantonResolvers.mjs';
import { createJobPageUrlResolver } from './lib/job-page-url.mjs';
import { isOwnerEmail, isCanaryJob } from './lib/canaryAd.mjs';
import { commitInChunks } from './lib/firestore-batch.mjs';
import {
  createJobAlertMetrics,
  formatJobAlertMetricsLine,
  formatJobAlertMetricsMarkdown,
} from './lib/job-alert-metrics.mjs';
import {
  maxSampledRssBytes,
  withRssMetadataStepOutput,
} from './lib/job-alert-rss-metadata.mjs';
import { installFirestoreOpCounterOnAdminSdk } from './lib/firestore-op-counter.mjs';
import { getFirestoreDb } from './lib/firestore-admin.mjs';
import {
  buildJobAlertAuxiliaryReadPlan,
  buildJobAlertProfileRefs,
  mayHaveEmptyProfile,
} from './lib/job-alert-profile-reads.mjs';
import { isCrossChannelStop, isJobAlertExcluded } from '../services/emailSuppression.mjs';
import { isAccountDeletedTombstone } from '../functions/src/authAccountCleanup.js';
import { evaluateJobAlertConsent } from './lib/jobalert-backfill-core.mjs';
import { detectJobTitleLocaleDetails } from './lib/job-locale-utils.mjs';
import {
  CLAIM_TTL_MS,
  DELIVERY_STATES,
  deliveryEntryBlocksRetry,
  jobDedupKey,
  normalizeSentMap,
  normalizeDeliveryLedger,
  filterUnsentJobs,
  createUnsentJobPredicate,
  mergeDeliveryLedger,
  mergeSentJobs,
  removeDeliveryLedgerJobs,
  DEDUP_WINDOW_MS,
} from './lib/alert-sent-jobs.mjs';
import { computeDeliveryFinalize, computeProviderIntent, deliveryFinalizeAlreadyApplied } from './lib/job-alert-delivery-ledger.mjs';
import {
  L4_DELIVERY_CONTRACT_VERSION,
  L4_DELIVERY_CONSENT_WINDOW_MS,
  L4_DELIVERY_WATERMARK_PATH,
} from './lib/l4-alert-delivery-contract.mjs';
import { buildAlertInventory } from './lib/job-alert-inventory.mjs';
import { createBatchBookkeeper, ledgerContext } from './lib/job-alert-batch-bookkeeping.mjs';
import { derivePersonalizationPatch } from './lib/subscriber-personalization.mjs';
import { readNewsletterDataset } from '../services/newsletter-datasets.mjs';
import { createDiscoveryRanker, discoveryGeography, diversifyJobEmployers, findDiscoveryBlockedRecipients, DISCOVERY_COPY } from './lib/job-alert-discovery.mjs';
import { rankSelectionFast } from './lib/job-alert-planning-fastpath.mjs';
import { discoveryCanAttempt, claimDiscoveryDelivery, finalizeDiscoveryDelivery, partitionDiscoveryOutcomes } from './lib/job-alert-discovery-delivery.mjs';
import { createRegistrationGeoLookup, isSameIpGeo } from './lib/job-alert-ip-geography.mjs';
import { extractSlugFromSourcePage } from './backfill-newsletter-job-context.mjs';
import { runWithConcurrency, checkPageBodyLive } from './lib/live-link-check.mjs';
import {
  cachedLiveLinkResult,
  createPublishedJobPageChecker,
  inspectLiveJobs as inspectPublishedJobs,
  isCachedDeadLiveLink,
  JOB_LIVE_CHECK_CONCURRENCY,
  normalizeLiveLinkResult,
} from './lib/job-pages-live-checker.mjs';
import { computeScheduledSendAt, resolveEffectivePreferredHour, perUserSendTimeEnabled, logScheduleDistribution } from './lib/send-schedule.mjs';
import { JOB_ALERT_ENGAGEMENT_TIERS } from './lib/jobAlertEngagementTier.mjs';
import {
  JOB_ALERT_CADENCE_CEILING_DAYS,
  JOB_ALERT_NEXT_ELIGIBLE_FIELD,
  JOB_ALERT_REACTIVATION_BLOCKS,
  cadenceIndexReading,
  cadenceNextEligibleLowerBound,
  decayStampAfterSend,
  engagedSinceLastJobAlertSend,
  isJobAlertDueToday,
  nextJobAlertCadenceState,
  openedSinceLastJobAlertSend,
  reactivationAfterReturnVisit,
} from './lib/jobAlertCadence.mjs';
import { buildDeliveryDocId, uniqueUnknownFallback } from '../functions/src/lib/deliveryDocId.js';
import {
  assignJobRankingVariant,
  buildEmbeddedRankingUpdate,
  buildJobEmailDeliveryId,
  rankEmailJobs,
  rankingNeedsAffinityProfile,
  readJobEmailRankingConfig,
  stableJobId,
} from '../functions/src/lib/jobEmailRanking.js';
import { appendJobRankingParams } from '../functions/src/lib/jobEmailRankingLinks.js';
import { isSingleEmployerAlert } from '../functions/src/lib/employerCap.js';
import { buildRankingJobsManifest, recordJobEmailImpressions, resolveRankingImpressionsMode } from '../functions/src/lib/jobEmailRankingStore.js';
import { RANKING_PERSONALIZATION_OPT_OUT_FIELD, affinityRankingContext } from '../functions/src/lib/jobEmailAffinity.js';
import { loadJobEmailAffinityProfiles } from '../functions/src/lib/jobEmailAffinityStore.js';
import { dataControllerFooterLine } from '../functions/src/lib/dataControllerIdentity.js';
import { makePreferencesUrl, generateAutologinCode, makeAuthenticatedUrl as makeAuthenticatedUrlShared, signAutologinHrefs } from '../services/newsletterUrls.mjs';
import { makeAlertUnsubscribeUrl, makeAllAlertsUnsubscribeUrl } from './lib/job-alert-unsub-urls.mjs';
import {
  JOB_ALERT_SUBJECT_EXPERIMENT_ID,
  assignJobAlertSubjectVariant,
  jobAlertSubjectPeriodId,
  readJobAlertSubjectConfig,
  renderJobAlertSubject,
} from './lib/job-alert-subject-experiment.mjs';
import { isImmediateCompanyAlert } from './lib/company-alert-routing.mjs';
import { JOB_ALERT_SEND_FIELDS } from './lib/job-alert-send-fields.mjs';
import {
  DEFAULT_JOB_ALERT_LOOKBACK_MS,
  createJobAlertCandidateSelector,
  isOpenJobAlertJob,
  jobInventoryTimestampMs,
  resolveJobAlertCursor,
} from './lib/job-alert-newness.mjs';
import {
  comparePlanOutcomes,
  createJobAlertCandidateIndex,
  alertDiagnosticId,
  alertSampleKey,
  isAlertSampledForIndexCheck,
  resolveCandidateIndexConfig,
} from './lib/job-alert-candidate-index.mjs';
// localePathPrefix aliased to the local name this script has always used for
// its locale-aware URL construction — the implementation is the canonical
// shared helper (also used by send-newsletter.mjs, send-saved-jobs-digest.mjs).
import { localePathPrefix } from './lib/articleContent.mjs';
import { translationHoldReleasedMs } from './lib/translation-publication-hold.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// JOB_ALERTS_JOBS_PATH (solo ambiente, per i test e il bench) sposta il dataset
// letto; in produzione resta data/jobs.json, scritto dallo step di assemble.
const JOBS_PATH = process.env.JOB_ALERTS_JOBS_PATH || path.join(ROOT, 'data', 'jobs.json');
const BASE_URL = 'https://frontaliereticino.ch';
// Brand logos were offloaded to the CDN (#1705) — the origin `/images/brands`
// path now 404s, and email clients strip JS so there is no onerror fallback,
// leaving the icon blank. Canonical CDN host (mirrors blogImageCdn CDN_BLOG_BASE).
const IMAGE_CDN_BASE = 'https://cdn.frontaliereticino.ch';
const FROM_EMAIL = 'Frontaliere Ticino <alerts@frontaliereticino.ch>';
const DRY_RUN = process.argv.includes('--dry-run');
// The UTC calendar day the cadence gate reasons about (#5705). Overridable from
// the environment the same way send-daily-brief.mjs does it, for two reasons
// that are not testing conveniences: a rerun inside the same day recomputes the
// SAME due set and is therefore a no-op, and the cron's measured dispatch delay
// (median 240 min, max 590 for the `33 0 * * *` slot) cannot push a run across
// midnight into a different answer than the one the operator saw.
const TODAY_ISO = process.env.TODAY_ISO || new Date().toISOString().slice(0, 10);
// Telemetria per fase (perf-plan PR 1): durate, letture/scritture Firestore per
// collection, righe valutate, richieste HTTP del live-link, heap di picco. Una
// sola istanza per processo; la riga `JOBALERT_METRICS` esce a fine run.
export const jobAlertMetrics = createJobAlertMetrics();
const JOB_EMAIL_RANKING_CONFIG = readJobEmailRankingConfig();
// Quali impression di ranking scrive un invio: `full` (stats + eventi + manifest)
// oppure `manifest` (solo la consegna). `auto` sceglie `full` solo con un braccio
// di ranking non-control attivo. RC: JOB_EMAIL_RANKING_IMPRESSIONS_MODE.
export const JOB_EMAIL_RANKING_IMPRESSIONS_MODE = resolveRankingImpressionsMode({
  requested: process.env.JOB_EMAIL_RANKING_IMPRESSIONS_MODE,
  config: JOB_EMAIL_RANKING_CONFIG,
});
const JOB_ALERT_SUBJECT_CONFIG = readJobAlertSubjectConfig();
const JOB_ALERT_SUBJECT_PERIOD_ID = jobAlertSubjectPeriodId(TODAY_ISO);
const JOB_EMAIL_RANKING_RUN_ID = process.env.GITHUB_RUN_ID
  || process.env.RUN_ID
  || `${TODAY_ISO}_${process.pid}_${Date.now()}`;
// First-send fallback. Once the recipient has a successful job-alert send,
// selectJobAlertCandidates() replaces this fixed bound with that recipient's
// last_sent_at cursor. crawledAt remains an availability clock; firstSeenAt is
// still the only novelty clock used by copy/badges and freshnessBoost.
const MATCH_WINDOW_MS = DEFAULT_JOB_ALERT_LOOKBACK_MS;
// Max job cards rendered in one alert email. Also the honest basis for the
// subject/hero counts and for the sentJobIds rotation (only what the user
// actually SAW is marked as sent).
const MAX_JOB_CARDS = 10;
const MAX_RETRY_COUNT = 2; // Max 2 retries (original + 2 = 3 total attempts)
const RETRY_COLLECTION = 'job_alert_retry_queue';
// Engagement-tier send priority: daily openers first, weekly last. Used both
// to decide which alerts consume the shared cascade budget when it cannot
// cover everyone today (see capacity check below), and to re-sort the finished
// batch so a mid-send quota exhaustion still favors the most-engaged recipients.
const ENGAGEMENT_SEND_PRIORITY = {
  [JOB_ALERT_ENGAGEMENT_TIERS.DAILY]: 0,
  [JOB_ALERT_ENGAGEMENT_TIERS.OPEN_EVERY_OTHER_DAY]: 1,
  [JOB_ALERT_ENGAGEMENT_TIERS.WEEKLY]: 2,
};
// Reserve a slice of today's remaining cascade quota so send-time errors
// (soft-throttle, a provider tripping mid-run) don't push otherwise-fitting
// alerts into tomorrow's retry queue.
const QUOTA_BUFFER_RATIO = 0.1;

// The cascade quota is the only send budget. It must not be used as a
// candidate-selection cap: zero-match, deduped and dead-link alerts do not
// consume an email slot, so slicing the alert list before matching underfills
// every run with a backlog. Memory safety is provided by the bounded planning
// batches below, not by silently dropping eligible candidates.
export function resolveJobAlertCapacity({
  alertCount,
  availableQuota,
} = {}) {
  const count = Number.isSafeInteger(alertCount) && alertCount > 0 ? alertCount : 0;
  const quota = Number.isFinite(Number(availableQuota)) ? Math.max(0, Math.floor(Number(availableQuota))) : 0;
  const quotaBuffer = Math.ceil(quota * QUOTA_BUFFER_RATIO);
  const quotaCapacity = Math.max(0, quota - quotaBuffer);
  return {
    quotaBuffer,
    quotaCapacity,
    capacity: Math.min(count, quotaCapacity),
  };
}

// Keep the full match working set well below the 16-plan group that OOMed.
// Broad backfilled alerts can each match thousands of rows; even after feature
// caches were scoped per group, 16 simultaneous plans exceeded Node's 4 GiB
// heap in production. Eight plans keep the group bounded while feeding the
// 16-link prefetch pool. Provider requests remain coalesced independently below.
// Con l'indice dei candidati (perf-plan PR 2) i match per alert sono piccoli e la
// dimensione del gruppo non e' piu' il limite di memoria: JOB_ALERT_PLAN_BATCH_SIZE
// (Remote Config) permette di provare 32 o 64 in un dry-run guardando l'heap di
// picco nella riga JOBALERT_METRICS, senza una PR. Il default resta 8: alzarlo
// senza la misura in produzione e' proprio cio' che le correzioni anti-OOM hanno
// smesso di fare.
export const DEFAULT_JOB_ALERT_PLAN_BATCH_SIZE = 8;
export function resolveJobAlertPlanBatchSize(env = process.env) {
  const raw = String(env.JOB_ALERT_PLAN_BATCH_SIZE ?? '').trim();
  const parsed = /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 256 ? parsed : DEFAULT_JOB_ALERT_PLAN_BATCH_SIZE;
}
export const JOB_ALERT_PLAN_BATCH_SIZE = resolveJobAlertPlanBatchSize();
const JOB_ALERT_SEND_BATCH_SIZE = 64;

/** Build per-run profile references; auxiliary state is fetched only after cadence. */
// Canonical title of the job-alert matcher monitor. Kept stable across the
// change of measure (owner decision 2026-10-04, issue 9060) so the issue
// history stays in one thread; the trigger is now the matcher-health probes of
// scripts/lib/job-alert-matcher-health.mjs, not the zero-match yield.
const MATCHER_MONITOR_ISSUE_TITLE = '[Monitor] Job-alert zero-match rate above threshold';

// Testing allowlist: set to a Set of emails for admin-only testing,
// or null to enable for all users.
// Can also be set at runtime via TARGET_EMAIL env var (single email) — useful
// for workflow_dispatch test sends without code changes.
const TARGET_EMAIL_RAW = (process.env.TARGET_EMAIL || '').trim().toLowerCase();
const ALLOWED_EMAILS = TARGET_EMAIL_RAW ? new Set([TARGET_EMAIL_RAW]) : null;

// Dettaglio per alert nel log: ogni alert inviato, saltato o scartato ha la sua
// riga con il motivo, così si risale a chi è stato filtrato e perché. Il funnel
// in fondo al log e nel Job Summary dà i totali. JOB_ALERT_LOG_DETAIL=0 spegne
// le righe per alert; il funnel resta.
const JOB_ALERT_LOG_DETAIL = process.env.JOB_ALERT_LOG_DETAIL !== '0';
const logDetail = (...args) => {
  if (JOB_ALERT_LOG_DETAIL) console.log(...args);
};

// Totali delle chiamate al cascade in questo run: alimentano la tabella dei
// provider (una volta sola) e la riga di link audit del funnel.
const cascadeStats = { calls: 0, linkAuditBatches: 0, linkAuditDefects: 0 };
function noteCascadeResult(result) {
  cascadeStats.calls += 1;
  if (result?.linkAudit) {
    cascadeStats.linkAuditBatches += 1;
    if (!result.linkAudit.ok) cascadeStats.linkAuditDefects += 1;
  }
}

// Stampa il funnel e scrive il Job Summary. La chiamano tutti i ritorni, anche
// quelli senza alert o senza inventario: il numero delle email (zero compreso,
// retry compresi) deve esserci in ogni run. Gli argomenti mancanti valgono zero.
async function printJobAlertFunnel({ funnelIn = {}, zeroMatch = {}, sends = {}, retryOutcome }) {
  // La tabella dei provider sta nel Job Summary, non nel log: nel log basta una riga.
  let providers = [];
  if (cascadeStats.calls > 0) {
    const { getProviderStats } = await import('./lib/email-cascade.mjs');
    providers = getProviderStats();
    const providerLine = formatJobAlertProviderLine(providers);
    if (providerLine) console.log(providerLine);
  }
  const funnel = buildJobAlertFunnel({
    ...funnelIn,
    noCandidate: zeroMatch.noEligibleCandidateCount ?? 0,
    emptyProfile: zeroMatch.emptyProfileCount ?? 0,
    zeroMatch: zeroMatch.zeroMatchCount ?? 0,
    // Gli alert non visitati dal ciclo (quota finita) restano per il giorno dopo:
    // li conta la differenza con gli eleggibili, non un contatore a parte.
    quotaDeferred: Math.max(0, (funnelIn.eligible ?? 0) - (zeroMatch.alertCount ?? 0)),
    planned: sends.planned ?? 0,
    sent: sends.sent ?? 0,
    failed: sends.failed ?? 0,
    discoveryUnknown: sends.discoveryUnknown ?? 0,
    ambiguous: (sends.ambiguous ?? 0) + (retryOutcome.ambiguous ?? 0),
    retrySent: retryOutcome.succeeded,
    uniqueRecipients: new Set([...(sends.recipients ?? []), ...retryOutcome.recipients]).size,
  }, { dryRun: DRY_RUN });
  const mode = DRY_RUN ? 'DRY RUN' : (ALLOWED_EMAILS ? 'TEST' : 'LIVE');
  const linkAudit = { batches: cascadeStats.linkAuditBatches, defects: cascadeStats.linkAuditDefects };
  for (const line of formatJobAlertFunnelLines(funnel, { date: TODAY_ISO, mode, linkAudit })) console.log(line);
  if (writeJobAlertStepSummary(formatJobAlertFunnelMarkdown(funnel, { date: TODAY_ISO, mode, providers, linkAudit }))) {
    console.log('   📝 Job Summary aggiornato (GITHUB_STEP_SUMMARY)');
  }
}

if (TARGET_EMAIL_RAW) {
  console.log('🎯 TARGET_EMAIL set — limiting send to one test recipient');
}

// The one-click unsubscribe endpoint (RFC 8058) and its two HMAC link builders
// now live in scripts/lib/job-alert-unsub-urls.mjs — imported above and shared
// with scripts/send-company-alerts.mjs.

// makePreferencesUrl (and its per-locale slug table) lives in
// services/newsletterUrls.mjs — shared with send-newsletter.mjs and the
// welcome-email Cloud Function so the HMAC token scheme can't drift
// (AGENTS.md #6). localePathPrefix lives in ./lib/articleContent.mjs
// (shared with send-newsletter.mjs / send-saved-jobs-digest.mjs).

// Canton-aware job-board section resolver (mirrors
// migrate-all-known-job-slugs-canton-aware.mjs). Every canton has its own
// board section (cerca-lavoro-vaud, jobs-in-aargau, …); the generic
// Switzerland-wide allJobsUrl CTA (no single canton to resolve) uses the
// AGGREGATE_KEY section instead.
const cantonSlugFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-url-slugs.json'), 'utf8'));
const municipalitiesFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-municipalities.json'), 'utf8'));
const { resolveCantonSection, resolveJobCanton } = createCantonResolvers({ cantonSlugFile, municipalitiesFile });

// ── Pre-send live-link preflight (issue #3172) ──────────────────────
// data/jobs.json is a periodic crawl snapshot; a job listed as "recent" at
// crawl-time can be pulled/expired by an employer, or its per-locale SSG page
// may not have deployed yet, before this script actually sends the alert.
//
// This CANNOT reuse the plain HEAD-check from check-journalist-article-links.mjs
// (scripts/lib/live-link-check.mjs checkLink): that check is blind to our own
// job pages — the site's soft-404 policy (AGENTS.md "Static SEO Pages": no
// real 404s, always a bridge) means an expired job's URL keeps returning 200
// forever, rendering the "Questa offerta di lavoro non è più attiva"
// soft-landing page instead (build-plugins/jobsSeoPagesPlugin.ts
// buildSoftLandingHtml). So a HEAD/status check alone is a no-op here — it
// was passing 200 for exactly the expired jobs it was meant to catch.
// checkPageBodyLive (scripts/lib/live-link-check.mjs, shared with
// check-journalist-article-links.mjs) is the real liveness signal: GET + look
// for the `window.__EXPIRED_JOB_DATA__` marker buildSoftLandingHtml alone
// seeds.
// The exact frontaliereticino.ch job-page URL that will be embedded in the
// alert email for this locale (mirrors the `rawJobUrl` built inside
// buildAlertEmail, minus the alert-specific utm query string — irrelevant to
// liveness and would otherwise fragment the cache key per alertId).
// The one implementation lives in scripts/lib/job-page-url.mjs: the CompanyAlert sender
// asks the same question («is this job's page online?») and must build the same URL.
const jobPageUrl = createJobPageUrlResolver({ cantonSlugFile, municipalitiesFile, baseUrl: BASE_URL, localePathPrefix });

// Delegates to the shared checkPageBodyLive (scripts/lib/live-link-check.mjs)
// — kept as its own export/name here since it's the job-alerts-specific
// liveness check callers and tests reach for. Exported for tests.
export const checkJobPageLive = checkPageBodyLive;

/**
 * Job-alerts keeps its historical URL and metrics contract while the actual
 * manifest/HTTP policy is shared with the other job-email senders.
 */
export async function inspectLiveJobs(
  jobs,
  locale,
  cache,
  options = {},
) {
  return inspectPublishedJobs(jobs, locale, cache, {
    ...options,
    urlFor: options.urlFor || ((job, selectedLocale) => jobPageUrl(job, selectedLocale)),
    onFailOpen: options.onFailOpen || (() => jobAlertMetrics.count('liveLinkFailOpen')),
    log: options.log || logDetail,
  });
}

/**
 * Sceglie COME si risponde a «la pagina di questo annuncio e' viva?» per l'intera
 * run (perf-plan PR 5): col manifest delle pagine pubblicate, una sola richiesta,
 * oppure col controllo HTTP per pagina di sempre (con il suo fail-open).
 *
 * Il manifest si usa solo se si scarica, e' abbastanza recente rispetto ai dati e
 * copre abbastanza annunci aperti; altrimenti `source` e' `http` e il motivo e'
 * nel log. Con il manifest il fail-open e' spento: l'assenza di una pagina non e'
 * un guasto di rete. Gli annunci non ancora pubblicati vengono quindi rimandati,
 * non spediti: restano nella finestra della run successiva, perche' il cursore del
 * destinatario avanza solo con un invio e il dedup (`sentJobIds`) conosce solo cio'
 * che e' stato mostrato.
 *
 * Esportata per i test.
 */
export async function createLiveLinkChecker(options = {}) {
  return createPublishedJobPageChecker({
    ...options,
    metrics: options.metrics || jobAlertMetrics,
    urlFor: options.urlFor || ((job, locale) => jobPageUrl(job, locale)),
  });
}

async function filterLiveJobs(jobs, locale, cache) {
  return (await inspectLiveJobs(jobs, locale, cache)).jobs;
}

/**
 * Rank first, then live-check only the candidates that can fill this email.
 *
 * The old pipeline live-checked every item in `matched` before asking the
 * ranking layer for its ten cards. On the 26/09 run that was 470,653 matched
 * rows and 52,526 distinct page URLs. Ranking the complete list is cheap and
 * deterministic; liveness is not. This loop checks the ranked shortlist,
 * removes any dead URL, and re-ranks only when a replacement is needed. When
 * the shortlist is live, the result is exactly the old
 * `rankEmailJobs(filterLiveJobs(matched))` result without fetching the unused
 * tail of the pool. If a shortlist looks like a network-wide failure, the
 * existing fail-open rule is re-evaluated against the full matched pool before
 * deciding whether to preserve the shortlist or choose live replacements.
 */
async function rankLiveJobsForEmail(
  matched,
  locale,
  cache,
  rankingOptions,
  { limit = MAX_JOB_CARDS, initialRanked = null, check = checkJobPageLive, failOpen = true, checkBudget = limit } = {},
) {
  const excludedUrls = new Set();
  const checkedUrls = new Set();
  const inspectedByUrl = new Map();
  let ranked = initialRanked;

  const inspectWithinBudget = async (jobs) => {
    const uniqueUrls = [...new Set(jobs.map((job) => jobPageUrl(job, locale)).filter(Boolean))];
    for (const url of uniqueUrls) {
      if (cachedLiveLinkResult(cache, url)) checkedUrls.add(url);
    }
    const uncachedUrls = uniqueUrls.filter((url) => !cachedLiveLinkResult(cache, url));
    const remaining = Math.max(0, checkBudget - checkedUrls.size);
    for (const url of uncachedUrls.slice(0, remaining)) checkedUrls.add(url);
    return inspectLiveJobs(jobs, locale, cache, { check, maxNewChecks: remaining, failOpen });
  };

  // Verifiche gratuite (manifest, `checkBudget` infinito): UNA passata di lookup su tutto
  // `matched` PRIMA del ciclo, e si escludono subito gli URL morti. Senza questo pre-filtro
  // ogni iterazione escluderebbe al piu' `limit` morti e ri-classificherebbe tutto `matched`
  // (map, sort, diversify, affinity per job): O((morti/limit) x n log n) per alert, con
  // decine di migliaia di annunci non ancora pubblicati dopo deploy radi. Cosi' il ciclo fa
  // al piu' UNA classifica, sui soli candidati vivi. L'ordine fra annunci a pari punteggio
  // (`diversifyEqualRankGroups`) puo' differire da quello del ciclo iterativo solo nei casi
  // in cui questo avrebbe iterato, e in entrambi i casi e' una classifica valida dei soli
  // annunci vivi. Il ramo HTTP (budget finito) non passa di qui e resta identico.
  if (!Number.isFinite(checkBudget)) {
    await inspectLiveJobs(matched, locale, cache, { check, failOpen });
    for (const job of matched) {
      const url = jobPageUrl(job, locale);
      if (url && isCachedDeadLiveLink(cache, url)) excludedUrls.add(url);
    }
    if (ranked && ranked.some((job) => excludedUrls.has(jobPageUrl(job, locale)))) ranked = null;
  }

  while (true) {
    if (!ranked) {
      const candidates = matched.filter((job) => {
        const url = jobPageUrl(job, locale);
        return !url || !excludedUrls.has(url);
      });
      ranked = rankEmailJobs(candidates, { ...rankingOptions, limit });
    }
    if (ranked.length === 0) return [];

    let result = await inspectWithinBudget(ranked);
    for (const job of ranked) {
      const url = jobPageUrl(job, locale);
      if (url) inspectedByUrl.set(url, job);
    }
    // The outage rule needs a minimum sample, but with the per-employer cap a
    // shortlist can hold fewer cards than that (3 for a dominant employer).
    // After a replacement round, judge the live ratio on everything inspected
    // so far (cached answers, no new request) so an outage is still
    // recognised instead of emptying the email.
    if (!result.failOpen && inspectedByUrl.size > ranked.length) {
      const cumulative = await inspectLiveJobs([...inspectedByUrl.values()], locale, cache, { check, maxNewChecks: 0, failOpen });
      if (cumulative.failOpen) result = cumulative;
    }
    if (result.failOpen) {
      // A dead top-ten shortlist is not enough evidence of a transient
      // network failure: the lower-ranked pool may contain the live cards
      // needed to replace it. Reuse the existing ratio guard on the full pool
      // before returning anything unfiltered. This keeps true fail-open
      // behaviour for an outage while preventing dead cards from winning over
      // live replacements.
      // The shortlist has exhausted this alert's HTTP budget. The full-pool
      // pass is therefore a bounded fail-open classification: cached answers
      // are respected, while the uncached tail is treated as unverified rather
      // than triggering another network scan. This keeps the replacement pool
      // live-orderable without reintroducing the pre-#9314 fan-out.
      const fullResult = await inspectWithinBudget(matched);
      if (fullResult.failOpen) {
        const knownDeadUrls = new Set(
          matched
            .map((job) => jobPageUrl(job, locale))
            .filter((url) => isCachedDeadLiveLink(cache, url)),
        );
        const fallbackCandidates = [...fullResult.knownLiveJobs, ...fullResult.unknownJobs].filter((job) => {
          const url = jobPageUrl(job, locale);
          return !url || !knownDeadUrls.has(url);
        });
        return rankEmailJobs(
          fallbackCandidates.length > 0 ? fallbackCandidates : fullResult.jobs,
          { ...rankingOptions, limit },
        );
      }
      ranked = rankEmailJobs(fullResult.jobs, { ...rankingOptions, limit });
      continue;
    }

    const deadUrls = new Set(
      ranked
        .map((job) => jobPageUrl(job, locale))
        .filter((url) => isCachedDeadLiveLink(cache, url)),
    );
    // Con `checkBudget` infinito (manifest) il ciclo termina comunque: ogni iterazione esclude
    // almeno un URL morto NUOVO (`ranked` e' ricalcolato sui candidati senza `excludedUrls`),
    // quindi al piu' |matched| iterazioni. `limit` resta il numero di card, mai il budget.
    if (deadUrls.size === 0 || checkedUrls.size >= checkBudget) return result.jobs;

    for (const url of deadUrls) excludedUrls.add(url);
    ranked = null;
  }
}

/**
 * Background filler of the `filterLiveJobs` cache. The send loop used to await
 * each alert's live-link batch before scoring the next alert, so the network
 * sat idle during scoring and a batch of 2 new URLs used 2 of the pool slots
 * (run 35422626497: ~260 s of the ~9 min matching loop spent inside those
 * awaits). This keeps ONE pool of `concurrency` workers busy across alerts
 * while scoring continues, so `filterLiveJobs` later finds every URL cached.
 *
 * Same check (`checkJobPageLive`), same URL (`jobPageUrl`), same cache, same
 * cap on in-flight requests: only WHEN a URL is checked changes, never what
 * the check answers. A check that throws leaves its URL uncached, so
 * `filterLiveJobs` re-checks it exactly as it would have without prefetch.
 * Exported for tests.
 */
function createJobLivenessPrefetcher(cache, { concurrency = JOB_LIVE_CHECK_CONCURRENCY, check = checkJobPageLive } = {}) {
  const queue = [];
  let head = 0;
  const queued = new Set();
  let totalQueued = 0;
  let active = 0;
  let idleWaiters = [];
  // Workers have already copied the URLs they are checking before an await,
  // so consumed queue entries can be dropped safely. Without compaction the
  // old queue array retained every URL from every alert batch until process
  // exit, defeating the bounded-plan memory boundary on large catch-ups.
  const compactQueue = () => {
    if (head === 0) return;
    if (head === queue.length || (head >= 1024 && head * 2 >= queue.length)) {
      queue.splice(0, head);
      head = 0;
    }
  };
  const settleIfIdle = () => {
    if (active !== 0 || head < queue.length) return;
    compactQueue();
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };
  const worker = async () => {
    active += 1;
    try {
      while (head < queue.length) {
        const url = queue[head];
        head += 1;
        try {
          const result = normalizeLiveLinkResult(await check(url));
          if (result.known) cache.set(url, result);
        } catch {
          // Left uncached on purpose — filterLiveJobs checks it again.
        } finally {
          // The cache, not this set, is the durable de-duplication record once
          // a check has completed. A thrown check is deliberately retryable.
          queued.delete(url);
          compactQueue();
        }
      }
    } finally {
      active -= 1;
      settleIfIdle();
    }
  };
  return {
    enqueue(jobs, locale) {
      for (const job of jobs) {
        const url = jobPageUrl(job, locale);
        if (!url || cachedLiveLinkResult(cache, url) || queued.has(url)) continue;
        queued.add(url);
        queue.push(url);
        totalQueued += 1;
      }
      while (active < concurrency && head < queue.length) void worker();
    },
    drain() {
      return new Promise((resolve) => {
        idleWaiters.push(resolve);
        settleIfIdle();
      });
    },
    /** URLs ever queued, and those not yet answered (waiting or in flight). */
    stats() {
      return {
        queued: totalQueued,
        pending: queue.length - head + active,
        retained: queue.length,
      };
    },
  };
}

/**
 * Run plan/build work in bounded batches so full match lists are released after
 * each batch. The callback is awaited before the next slice is created; the
 * sender uses this to keep its per-alert plan memory proportional to the batch
 * size instead of to the whole audience. Provider sends are coalesced separately
 * so reducing the planning batch does not fragment provider requests.
 */
export async function forEachJobAlertPlanBatch(
  alerts,
  callback,
  batchSize = JOB_ALERT_PLAN_BATCH_SIZE,
) {
  if (!Array.isArray(alerts)) return;
  if (typeof callback !== 'function') throw new TypeError('callback must be a function');
  const size = Number.isInteger(batchSize) && batchSize > 0
    ? batchSize
    : JOB_ALERT_PLAN_BATCH_SIZE;
  for (let start = 0; start < alerts.length; start += size) {
    // A sender can stop after exhausting the real provider budget without
    // pretending that the unvisited tail did not exist. The callback's false
    // return is intentionally optional so existing callers remain unchanged.
    const continuePlanning = await callback(alerts.slice(start, start + size));
    if (continuePlanning === false) break;
  }
}

// Brand logo lookup. Builds slug→filename map from public/images/brands/ at
// startup (~72 logos). Used to render company logos in job cards instead of
// the initial-letter placeholder. Falls back to initial when no logo matches.
const BRAND_LOGOS_DIR = path.join(ROOT, 'public', 'images', 'brands');
const BRAND_LOGO_BY_SLUG = (() => {
  try {
    const files = fs.readdirSync(BRAND_LOGOS_DIR);
    const map = new Map();
    for (const filename of files) {
      const m = filename.match(/^(.+)\.(png|jpg|jpeg|svg|webp)$/i);
      if (m) map.set(m[1].toLowerCase(), filename);
    }
    return map;
  } catch (err) {
    if (err && /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
      return new Map();
    }
    throw err;
  }
})();

// Brand aliases: when crawlers emit different legal-entity names for the same
// parent brand (e.g. "Coop Genossenschaft" vs "Coop Ticino"), map them to the
// bundled logo slug. Add new entries lower-cased on the LEFT, slug on the RIGHT.
const BRAND_ALIASES = new Map([
  ['coop-genossenschaft', 'coop-ticino'],
  ['coop-svizzera', 'coop-ticino'],
  ['eoc', 'eoc-ente-ospedaliero-cantonale'],
  ['eoc-ospedaliero-cantonale', 'eoc-ente-ospedaliero-cantonale'],
  ['tether-operations', 'tether'],
  ['tether-io', 'tether'],
  ['amministrazione-cantonale-ticino', 'amministrazione-cantonale-ti'],
  ['banca-cler-ag', 'banca-cler'],
  ['banca-sempione-sa', 'banca-sempione'],
  ['bps-suisse-sa', 'bps-suisse'],
  ['avaloq-group-ag', 'avaloq'],
  ['alpiq-holding', 'alpiq'],
  ['agie-charmilles-management', 'agie-charmilles'],
  ['gf-machining-solutions', 'agie-charmilles'],
  ['boggi-milano-sa', 'boggi-milano'],
]);

// Strip common legal suffixes so "Banca Cler AG" matches "banca-cler.png".
const LEGAL_SUFFIX_RE = /[- ](?:sa|sagl|s-a|ag|gmbh|s-r-l|srl|spa|s-p-a|holding|group|international|svizzera|suisse|ticino)(?:[- ](?:sa|sagl|ag|gmbh|holding|group))?$/;

// First PARSEABLE date among candidates → epoch ms (0 if none). Local twin of
// build-plugins/shared/firstParsableDate.ts (runtime .mjs, cannot import .ts):
// stops a malformed postedDate from shadowing another usable date.
function firstParsableMs(...values) {
  for (const v of values) {
    if (v === null || v === undefined || v === '') continue;
    const ts = new Date(v).getTime();
    if (Number.isFinite(ts)) return ts;
  }
  return 0;
}

// `crawledAt` means "last verified live" for the rolling inventory and is
// intentionally excluded here: publisher projections refresh it on every sync.
// Real novelty is anchored to the immutable discovery/source dates instead.
// An agency job held out of publication until its titles were translated is
// new to the site from its release (scripts/lib/translation-publication-hold.mjs).
export function jobRealFreshnessMs(job) {
  return Math.max(firstParsableMs(job?.firstSeenAt, job?.postedDate), translationHoldReleasedMs(job));
}

/**
 * Whether an offer may be described as new in the email copy.
 *
 * The sender still uses `crawledAt` to keep the live inventory available to
 * normal alerts and the first `backfill-newsletter` send. This separate
 * predicate prevents that availability check from becoming a false novelty
 * claim. Unknown dates are conservative: the offer can still be delivered,
 * but it is described as selected rather than new.
 */
export function isActuallyNewJob(job, nowMs = Date.now(), windowMs = FRESHNESS_BOOST_48H_MS) {
  const freshnessMs = jobRealFreshnessMs(job);
  return freshnessMs > 0
    && Number.isFinite(nowMs)
    && Number.isFinite(windowMs)
    && freshnessMs <= nowMs
    && nowMs - freshnessMs <= windowMs;
}

function trySlug(slug) {
  if (!slug) return null;
  const aliased = BRAND_ALIASES.get(slug) || slug;
  const filename = BRAND_LOGO_BY_SLUG.get(aliased);
  return filename ? `${IMAGE_CDN_BASE}/images/brands/${filename}` : null;
}

function brandLogoUrl(companyName, companyKey) {
  if (!companyName && !companyKey) return null;
  // 1. Crawler-provided companyKey (already normalized, most reliable).
  if (companyKey) {
    const hit = trySlug(String(companyKey).toLowerCase());
    if (hit) return hit;
  }
  // 2. Slugified display name.
  const baseSlug = String(companyName || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!baseSlug) return null;
  const direct = trySlug(baseSlug);
  if (direct) return direct;
  // 3. Strip a single legal-suffix tier ("Banca Cler AG" → "banca-cler").
  const stripped = baseSlug.replace(LEGAL_SUFFIX_RE, '');
  if (stripped !== baseSlug) {
    const hit = trySlug(stripped);
    if (hit) return hit;
  }
  return null;
}

function resolveAvatarSrc(job) {
  // Bundled, high-quality brand logo only. No Google-favicon tier: it serves a
  // grey globe for domains it can't resolve (and the wrong logo for aggregator
  // hosts), both of which look broken in an inbox. A null result renders the
  // coloured initial-letter avatar instead.
  const bundled = brandLogoUrl(job.company, companyLogoKeyForJob(job));
  if (bundled) return { src: bundled, kind: 'bundled' };
  return null;
}

// formatSalary moved to services/newsletter-content.mjs (#6104) — shared
// with send-saved-jobs-digest.mjs so the two job-card renderers can't drift.

// ── i18n strings for email template ─────────────────────────
const EMAIL_STRINGS = {
  it: {
    subjectNew: (n) => `\ud83d\udd14 ${n} nuov${n === 1 ? 'a offerta' : 'e offerte'}`,
    subjectFor: 'per',
    subjectDefault: 'le tue offerte',
    preheader: (n, label, fresh = true) => fresh
      ? `${n} nuov${n === 1 ? 'a offerta' : 'e offerte'}: ${label}`
      : `${n} offert${n === 1 ? 'a selezionata' : 'e selezionate'}: ${label}`,
    heroTitle: (n, fresh = true) => fresh
      ? `\ud83d\udd14 ${n} nuov${n === 1 ? 'a offerta' : 'e offerte'} per te`
      : `\ud83d\udd14 ${n} offert${n === 1 ? 'a selezionata' : 'e selezionate'} per te`,
    filters: 'Filtri',
    sectionLabel: '\ud83d\udcbc Lavoro',
    sectionTitle: 'Le offerte che fanno per te',
    sectionDesc: 'Selezionate in base ai tuoi filtri, aggiornate ogni giorno.',
    townFill: (towns, cantons, some) => `${some ? 'Poche' : 'Nessuna'} novità ${/^a/i.test(towns) ? 'ad' : 'a'} ${towns}: ecco ${some ? 'anche ' : ''}quelle nel resto ${cantons.length > 1 ? 'dei cantoni' : 'del Canton'} ${cantons.join(', ')}.`,
    viewAll: 'Vedi tutte le offerte \u2192',
    closer: 'Conosci qualcuno che cerca lavoro in Ticino? Inoltra questa email.',
    closerSign: 'Alla prossima. \u2615',
    manageAlerts: 'Gestisci le tue alert',
    unsubThis: (filters) => `Non vuoi pi\u00f9 ricevere alert per <strong>${filters}</strong>?`,
    unsubThisLink: 'Disiscriviti da questa alert',
    unsubAll: 'Disiscriviti da tutte le alert',
    unsubJoke: '\u2014 giuro che non piangeremo. (Forse un po\'.)',
    newBadge: '\u2728 NUOVA',
    fallbackTitle: 'Offerta di lavoro',
    allOffers: 'tutte le offerte',
    at: 'presso',
    more: 'altre offerte',
    intendedFor: (email, filter) => `Questa email \u00e8 stata inviata a ${email} in base al tuo alert: <strong>${filter}</strong>.`,
  },
  en: {
    subjectNew: (n) => `\ud83d\udd14 ${n} new job${n === 1 ? '' : 's'}`,
    subjectFor: 'for',
    subjectDefault: 'your alerts',
    preheader: (n, label, fresh = true) => fresh
      ? `${n} new job${n === 1 ? '' : 's'}: ${label}`
      : `${n} selected job${n === 1 ? '' : 's'}: ${label}`,
    heroTitle: (n, fresh = true) => fresh
      ? `\ud83d\udd14 ${n} new job${n === 1 ? '' : 's'} for you`
      : `\ud83d\udd14 ${n} selected job${n === 1 ? '' : 's'} for you`,
    filters: 'Filters',
    sectionLabel: '\ud83d\udcbc Jobs',
    sectionTitle: 'Jobs that match your criteria',
    sectionDesc: 'Selected based on your filters, updated every day.',
    townFill: (towns, cantons, some) => `${some ? 'Few' : 'No'} new jobs in ${towns}: here are ${some ? 'also ' : ''}those elsewhere in the ${cantons.length > 1 ? 'cantons' : 'canton'} of ${cantons.join(', ')}.`,
    viewAll: 'View all jobs \u2192',
    closer: 'Know someone looking for a job in Ticino? Forward this email.',
    closerSign: 'See you next time. \u2615',
    manageAlerts: 'Manage your alerts',
    unsubThis: (filters) => `Don't want alerts for <strong>${filters}</strong> anymore?`,
    unsubThisLink: 'Unsubscribe from this alert',
    unsubAll: 'Unsubscribe from all alerts',
    unsubJoke: '\u2014 we promise we won\'t cry. (Maybe a little.)',
    newBadge: '\u2728 NEW',
    fallbackTitle: 'Job offer',
    allOffers: 'all offers',
    at: 'at',
    more: 'more',
    intendedFor: (email, filter) => `This email was sent to ${email} based on your alert: <strong>${filter}</strong>.`,
  },
  de: {
    subjectNew: (n) => `\ud83d\udd14 ${n} neue Stelle${n === 1 ? '' : 'n'}`,
    subjectFor: 'f\u00fcr',
    subjectDefault: 'Ihre Alerts',
    preheader: (n, label, fresh = true) => fresh
      ? `${n} neue Stelle${n === 1 ? '' : 'n'}: ${label}`
      : `${n} ausgewählte Stelle${n === 1 ? '' : 'n'}: ${label}`,
    heroTitle: (n, fresh = true) => fresh
      ? `\ud83d\udd14 ${n} neue Stelle${n === 1 ? '' : 'n'} f\u00fcr Sie`
      : `\ud83d\udd14 ${n} ausgewählte Stelle${n === 1 ? '' : 'n'} f\u00fcr Sie`,
    filters: 'Filter',
    sectionLabel: '\ud83d\udcbc Stellen',
    sectionTitle: 'Passende Stellenangebote',
    sectionDesc: 'Ausgew\u00e4hlt nach Ihren Filtern, t\u00e4glich aktualisiert.',
    townFill: (towns, cantons, some) => `${some ? 'Wenig' : 'Nichts'} Neues in ${towns}: Hier sind ${some ? 'auch ' : ''}Stellen aus ${cantons.length > 1 ? 'den \u00fcbrigen Kantonen' : 'dem \u00fcbrigen Kanton'} ${cantons.join(', ')}.`,
    viewAll: 'Alle Stellen ansehen \u2192',
    closer: 'Kennen Sie jemanden, der im Tessin arbeiten m\u00f6chte? Leiten Sie diese E-Mail weiter.',
    closerSign: 'Bis zum n\u00e4chsten Mal. \u2615',
    manageAlerts: 'Alerts verwalten',
    unsubThis: (filters) => `Keine Alerts mehr f\u00fcr <strong>${filters}</strong>?`,
    unsubThisLink: 'Von diesem Alert abmelden',
    unsubAll: 'Von allen Alerts abmelden',
    unsubJoke: '\u2014 wir weinen bestimmt nicht. (Vielleicht ein bisschen.)',
    newBadge: '\u2728 NEU',
    fallbackTitle: 'Stellenangebot',
    allOffers: 'alle Angebote',
    at: 'bei',
    more: 'weitere',
    intendedFor: (email, filter) => `Diese E-Mail wurde an ${email} basierend auf deinem Alert gesendet: <strong>${filter}</strong>.`,
  },
  fr: {
    subjectNew: (n) => `\ud83d\udd14 ${n} nouvelle${n === 1 ? '' : 's'} offre${n === 1 ? '' : 's'}`,
    subjectFor: 'pour',
    subjectDefault: 'vos alertes',
    preheader: (n, label, fresh = true) => fresh
      ? `${n} nouvelle${n === 1 ? '' : 's'} offre${n === 1 ? '' : 's'}: ${label}`
      : `${n} offre${n === 1 ? '' : 's'} sélectionnée${n === 1 ? '' : 's'}: ${label}`,
    heroTitle: (n, fresh = true) => fresh
      ? `\ud83d\udd14 ${n} nouvelle${n === 1 ? '' : 's'} offre${n === 1 ? '' : 's'} pour vous`
      : `\ud83d\udd14 ${n} offre${n === 1 ? '' : 's'} sélectionnée${n === 1 ? '' : 's'} pour vous`,
    filters: 'Filtres',
    sectionLabel: '\ud83d\udcbc Emploi',
    sectionTitle: 'Les offres qui vous correspondent',
    sectionDesc: 'S\u00e9lectionn\u00e9es selon vos filtres, mises \u00e0 jour chaque jour.',
    townFill: (towns, cantons, some) => `${some ? 'Peu' : 'Pas'} de nouveaut\u00e9s ${towns.replace(/^(?:(Le )|(Les ))?/, (_, le, les) => (le ? 'au ' : les ? 'aux ' : '\u00e0 '))}\u00a0: voici ${some ? 'aussi ' : ''}les offres ailleurs dans ${cantons.length > 1 ? `les cantons (${cantons.join(', ')})` : frenchTheCanton(cantons[0])}.`,
    viewAll: 'Voir toutes les offres \u2192',
    closer: 'Vous connaissez quelqu\'un qui cherche un emploi au Tessin? Transf\u00e9rez cet email.',
    closerSign: '\u00c0 bient\u00f4t. \u2615',
    manageAlerts: 'G\u00e9rer vos alertes',
    unsubThis: (filters) => `Vous ne souhaitez plus recevoir d\'alertes pour <strong>${filters}</strong>?`,
    unsubThisLink: 'Se d\u00e9sabonner de cette alerte',
    unsubAll: 'Se d\u00e9sabonner de toutes les alertes',
    unsubJoke: '\u2014 promis, on ne pleurera pas. (Peut-\u00eatre un peu.)',
    newBadge: '\u2728 NOUVELLE',
    fallbackTitle: 'Offre d\'emploi',
    allOffers: 'toutes les offres',
    at: 'chez',
    more: 'autres',
    intendedFor: (email, filter) => `Cet e-mail a \u00e9t\u00e9 envoy\u00e9 \u00e0 ${email} en fonction de votre alerte\u00a0: <strong>${filter}</strong>.`,
  },
};

function getStrings(locale) {
  return EMAIL_STRINGS[locale] || EMAIL_STRINGS.it;
}

// makeAlertUnsubscribeUrl / makeAllAlertsUnsubscribeUrl moved to
// scripts/lib/job-alert-unsub-urls.mjs (#5012 phase 2) when the CompanyAlert
// immediate sender needed the same links. Keeping a copy here would have put
// the HMAC derivation in two files while its verifier lives in a third
// (functions/src/jobAlertUnsubscribe.js) — Non-Negotiable #6, and the exact
// drift class #5151 was spent extracting.

// generateAutologinCode lives in services/newsletterUrls.mjs (shared with
// send-newsletter.mjs and the win-back/sunset runner, AGENTS.md #6).

// makeAuthenticatedUrl is the shared builder in services/newsletterUrls.mjs
// (canonical under functions/src/lib/) — same autologin scheme as the weekly
// newsletter and the welcome email. Job alerts keep their own deterministic
// taxonomy: utm_source=job_alert, utm_medium=email, utm_campaign=alert_<id>.
// The explicit options also cover the defensive fallback URL used when a job
// has no resolvable slug; normal links keep the identical UTM values already
// present in utmBase.
//
// `sessionGated` (#5725) is threaded through because the shared builder is now
// fail-closed: it attaches `ne`/`ac` only to a destination on its allowlist, or
// to a call site that states in one string why that destination needs a session.
// Omitting it here would silently strip the credential from the job cards, which
// is the one place in this email where it is load-bearing.
const makeAuthenticatedUrl = (targetUrl, email, autologinCode, {
  utmSource = null,
  utmMedium = 'email',
  utmCampaign = null,
  sessionGated,
} = {}) =>
  makeAuthenticatedUrlShared(targetUrl, email, {
    autologinCode,
    utmSource,
    utmMedium,
    utmCampaign,
    preserveExistingUtmMedium: true,
    sessionGated,
  });

// ── Firebase Admin SDK (lazy init) ───────────────────────────

let _db = null;

// Test seam: inject a fake Firestore so the maileroo-meta writer can be unit-tested
// without real credentials. No-op in production (only tests call it).
export function __setFirestoreAdminForTest(fakeDb) {
  _db = fakeDb;
}

async function getFirestoreAdmin() {
  if (_db) return _db;
  _db = await getFirestoreDb();
  return _db;
}

/**
 * Re-read the authoritative alert, subscriber and channel documents at every
 * provider boundary. The audience scan is only a planning-time snapshot: even
 * a timestamp inside the exporter's 20-minute evidence window cannot prove
 * that the user has not unsubscribed since that read. A missing or changed
 * source fails closed and never manufactures a timestamp from `sent_at`.
 */
export async function ensureJobAlertConsentProof(item, { db = null, nowMs = Date.now() } = {}) {
  if (item?.meta?.isOperatorVerification) return { status: 'allowed', reason: 'operator-verification' };
  const email = String(item?.recipient?.email || '').trim().toLowerCase();
  const alertId = String(item?.meta?.alertId || '').trim();
  if (!email || !alertId || alertId.includes('/')) return { status: 'unknown', reason: 'missing-delivery-identity' };

  const currentMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  try {
    const firestore = db || await getFirestoreAdmin();
    const jobAlertRootRef = firestore.collection('job_alert_subscribers').doc(email);
    const refs = [
      jobAlertRootRef,
      firestore.collection('newsletter_subscribers').doc(email),
      jobAlertRootRef.collection('alerts').doc(alertId),
    ];
    const snapshots = typeof firestore.getAll === 'function'
      ? await firestore.getAll(...refs)
      : await Promise.all(refs.map((ref) => ref.get()));
    const [jobAlertRootSnap, newsletterSnap, alertSnap] = snapshots;
    if (!jobAlertRootSnap?.exists || !alertSnap?.exists) {
      return { status: 'unknown', reason: 'authoritative-document-missing' };
    }

    const jobAlertRoot = jobAlertRootSnap.data() || {};
    const alert = alertSnap.data() || {};
    const alertEmail = String(alert.email || '').trim().toLowerCase();
    if (alertEmail && alertEmail !== email) return { status: 'unknown', reason: 'recipient-identity-mismatch' };
    if (alert.active !== true || alert.paused === true) return { status: 'denied', reason: 'alert-inactive' };
    if (isJobAlertExcluded(jobAlertRoot.status)) return { status: 'denied', reason: 'subscriber-stopped' };

    const newsletter = newsletterSnap?.exists ? newsletterSnap.data() || {} : null;
    const consent = evaluateJobAlertConsent({ alert, subscriber: newsletter });
    if (consent.allowed !== true) {
      return { status: 'denied', reason: consent.reason || 'consent-not-established' };
    }

    item.meta.consentProof = {
      allowed: true,
      basis: consent.reason || 'unspecified',
      checkedAt: new Date(currentMs).toISOString(),
    };
    return { status: 'allowed', reason: consent.reason || 'unspecified' };
  } catch {
    // A provider call without a current, attributable consent source is never
    // safe. The caller's existing retry/defer path can try again later.
    return { status: 'unknown', reason: 'consent-lookup-failed' };
  }
}

// ── Load jobs from data/jobs.json ────────────────────────────

// Static floor for the 4 cities the subscriber-preference flags hardcode
// (jobAlertMatching.mjs preferenceCities). Without it, a subscriber whose
// home city has zero live jobs in today's crawl snapshot would fail to
// resolve to "ti" via the dataset-derived cityToCanton index below and fall
// through to CH-wide, even though same-canton jobs from nearby TI cities
// exist (review nit on PR #3146, issue #3155). Exported for direct unit
// testing — see tests/job-alert-geo-preference-pipeline.test.ts.
export const STATIC_CITY_CANTON_FLOOR = {
  lugano: 'ti', bellinzona: 'ti', mendrisio: 'ti', chiasso: 'ti',
};

// Returns the matching inventory AND a lightweight slug/id → geography index over
// the FULL dataset. The old implementation threw away everything outside a
// fixed 24h crawledAt window before it knew which recipient was being planned;
// that made a weekly/paused recipient lose the catch-up interval. We retain the
// inventory rows here and apply each recipient's cursor in main(). The index
// still covers the full dataset so a one-tap source job can recover its
// geography even when it is older than the current recipient window.
//
// Since perf-plan PR 3 the rows are a LEAN projection (scripts/lib/job-alert-inventory.mjs):
// the geo index keeps only `{geo, company}` per key, the second `recent` array is
// a count, and the row drops the crawler fields nobody reads and keeps
// `descriptionByLocale` off the V8 heap. JOB_ALERT_LEAN_INVENTORY=0 restores the
// full rows (kill switch, environment only).
function loadJobs() {
  const empty = () => ({
    inventory: [],
    recentCount: 0,
    freshCount: 0,
    locationIndex: new Map(),
    cityToCanton: new Map(),
  });
  if (!fs.existsSync(JOBS_PATH)) return empty();
  const jobs = readJsonFile(JOBS_PATH);
  if (!Array.isArray(jobs)) return empty();
  return buildAlertInventory(jobs, {
    nowMs: Date.now(),
    windowMs: MATCH_WINDOW_MS,
    cityCantonFloor: STATIC_CITY_CANTON_FLOOR,
    isFresh: (job) => isActuallyNewJob(job),
    lean: process.env.JOB_ALERT_LEAN_INVENTORY !== '0',
  });
}

// Resolve the geography of the job a one-tap alert was created from, via its
// stored slug / pinned id. Returns lowercased location + canton tokens ('' set
// filtered out by the caller).
function sourceJobLocationsFor(alert, locationIndex) {
  if (!locationIndex || locationIndex.size === 0) return [];
  const keys = [
    alert.sourceJobSlug,
    alert.specificJobId,
    ...(Array.isArray(alert.specificJobIds) ? alert.specificJobIds : []),
  ];
  for (const k of keys) {
    if (!k) continue;
    const meta = locationIndex.get(String(k).toLowerCase());
    if (meta?.geo?.length) return meta.geo;
  }
  return [];
}

// Resolve the job a subscriber CLICKED in a previous alert/newsletter email,
// from the ESP-recorded `last_clicked_url`, into its geography + employer. A
// click is the strongest intent signal we hold (the user picked that job out of
// the inbox) — fed at the highest weight into personalization + matching (#3025).
// The webhooks already persist `last_clicked_url`; we just consume it here,
// where the jobs index is available (functions have no job data).
function clickedJobMeta(lastClickedUrl, locationIndex) {
  if (!lastClickedUrl || !locationIndex || locationIndex.size === 0) {
    return { locations: [], company: '' };
  }
  // Reuse the canonical job-board-URL → slug parser (returns '' for non-job
  // URLs like preferences/unsubscribe links, so those are ignored).
  const slug = extractSlugFromSourcePage(lastClickedUrl);
  if (!slug) return { locations: [], company: '' };
  const meta = locationIndex.get(slug.toLowerCase());
  if (!meta) return { locations: [], company: '' };
  return { locations: meta.geo || [], company: meta.company || '' };
}

// Extract soft browsing signals from the personalization subdoc
// (newsletter_subscribers/{email}/private/personalization). `filterUsage.location`
// keys + viewed-job cities are the precise location data issue #2993 asks us to
// use; `searches[].query` + viewed-job categories add intent tokens.
function behaviorSignals(personalization) {
  if (!personalization || typeof personalization !== 'object') {
    return {
      behaviorLocations: [],
      behaviorTokens: [],
      filterLocations: [],
      applicationIntent: null,
      applicationIntentAuthUid: null,
    };
  }
  const viewedJobs = Array.isArray(personalization.viewedJobs) ? personalization.viewedJobs : [];
  const searches = Array.isArray(personalization.searches) ? personalization.searches : [];
  const filterLoc = personalization.filterUsage?.location;
  // Locations the user EXPLICITLY filtered by on-site — the strongest browsing
  // geo signal. Kept separate from the merged soft set so the graduated geo
  // preference (#2993) can rely on it without the noise of passive viewed-job
  // cities (a single curiosity click on a far-away role).
  const filterLocations = filterLoc && typeof filterLoc === 'object' ? Object.keys(filterLoc) : [];
  const behaviorLocations = [
    ...filterLocations,
    ...viewedJobs.map((v) => v?.location).filter(Boolean),
  ];
  const behaviorTokens = [
    ...searches.map((s) => s?.query).filter(Boolean),
    ...viewedJobs.map((v) => v?.category).filter(Boolean),
  ];
  return {
    behaviorLocations,
    behaviorTokens,
    filterLocations,
    applicationIntent: personalization.applicationIntent || null,
    applicationIntentAuthUid: typeof personalization.applicationIntentAuthUid === 'string'
      ? personalization.applicationIntentAuthUid.trim()
      : null,
  };
}

// ── Matching logic ───────────────────────────────────────────
// The relevance heuristic lives in services/jobAlertMatching.mjs
// (buildAlertProfile + scoreJobForAlert) so it is pure + unit-testable and
// shares the keyword tokenizer with the newsletter funnel. The matching loop
// in main() builds a per-alert profile (alert config + source-job intent +
// newsletter_subscribers profile) and scores every recent job against it.

// ── Email template ───────────────────────────────────────────

// Mirrors the confidence bar used by the upstream needsRetranslation gate
// (scripts/lib/dedicated-crawler-common.mjs, ~line 1395/1415: detectJobTitleLocaleDetails
// + minConfidence 0.55) so the two layers stay consistent.
const HEADLINE_LOCALE_MIN_CONFIDENCE = 0.55;

// Second, independent line of defense against a wrong-language headline
// (live bug, 2026-07-27: an 'it' subscriber's subject + lead card was built
// from an untranslated German title, even though a correctly-localized job
// sat lower in the same ranked list). The upstream `needsRetranslation` flag
// is supposed to fully exclude untranslated-title jobs before they ever reach
// `matchedJobs`, but by construction it can't catch every case (new
// employers, new source languages, code-switched titles under its confidence
// threshold). So rather than trust `shownJobs[0]` blindly, walk the
// rank-ordered list and headline the FIRST job whose title reliably reads as
// `locale` — a bad title can never become the thing a subscriber sees first,
// regardless of whether the upstream flag caught it.
//
// Pure + unit-testable (kept next to buildAlertEmail per this file's stated
// design goal — see the "Matching logic" comment above).
function selectHeadlineIndex(shownJobs, locale) {
  for (let i = 0; i < shownJobs.length; i++) {
    const job = shownJobs[i];
    const title = job.titleByLocale?.[locale] || job.titleByLocale?.it || job.title || '';
    const detected = detectJobTitleLocaleDetails(title, locale);
    const reliablyInLocale = detected.lang === locale || detected.confidence < HEADLINE_LOCALE_MIN_CONFIDENCE;
    if (reliablyInLocale) return i;
  }
  // Edge case: none pass (e.g. a single-job alert whose only job is
  // untranslated) — never break the "an alert always sends something"
  // guarantee, and never produce an empty subject. Fall back to today's
  // behavior: the top-ranked job leads regardless.
  return 0;
}

function buildAlertEmail(
  alert,
  matchedJobs,
  autologinEnabled = true,
  rankingContext = null,
  subjectExperiment = null,
  { discoveryMode = false, townPreference = null } = {},
) {
  const locale = nlNormLocale(alert.locale);
  const recommendation = pickNewsletterRecommendation({ locale, interest: 'jobs', campaign: 'jobalert' });
  const recommendationOwnsAutomation = isApplicationConciergeRecommendation(recommendation);
  const discoveryCopy = discoveryMode ? DISCOVERY_COPY[locale] : null;
  const s = discoveryCopy ? {
    ...getStrings(locale),
    heroTitle: () => discoveryCopy.title,
    preheader: () => discoveryCopy.description,
    sectionTitle: discoveryCopy.title,
    sectionDesc: discoveryCopy.description,
  } : getStrings(locale);
  const jobBoardPath = resolveCantonSection(locale, AGGREGATE_KEY);
  const localizedJobBoardPath = `${localePathPrefix(locale)}/${jobBoardPath}`;
  const autologinCode = autologinEnabled ? generateAutologinCode(alert.email) : null;
  // fallbackUnsigned: true reproduces this script's pre-consolidation behavior
  // (an unsigned link instead of a dropped one when NEWSLETTER_SECRET is
  // unset) — line ~830 below string-concatenates this value unguarded, so it
  // must never be null. email.toLowerCase().trim() reproduces the old local
  // implementation's exact query-param + token normalization (alert.email is
  // a raw Firestore field, not pre-normalized like send-newsletter.mjs's
  // subscriber.email).
  const preferencesUrl = makePreferencesUrl(alert.email.toLowerCase().trim(), locale, { fallbackUnsigned: true });

  const keyword = alert.keywords?.join(', ') || '';
  const locationLabel = alert.locations?.length > 0 ? alert.locations.join(', ') : '';
  const subjectLabel = keyword || locationLabel || s.subjectDefault;

  // Honest counts (live report: "186 nuove offerte per te" on an email showing
  // 10 cards). Every count the email states — subject "(+N more)", hero,
  // preheader — is based on the jobs actually RENDERED in this email, not the
  // full match-pool size: the pool is a rolling crawledAt window that re-admits
  // the whole re-crawled inventory daily, so its size says nothing about
  // novelty. `sentJobIds` says whether an offer is new to THIS alert; the
  // copy below makes the stronger site-wide "new" claim only when every shown
  // offer has a real first-seen/source date inside the freshness window.
  const shownJobs = matchedJobs.slice(0, MAX_JOB_CARDS);
  const nowMs = Date.now();
  // An email containing even one older re-crawl uses neutral copy. This keeps
  // the first backfill email useful for a subscriber who has never seen the
  // offer, without calling a standing publisher ad a newly published offer.
  const useNewCopy = shownJobs.length === 0
    || shownJobs.every((job) => isActuallyNewJob(job, nowMs));

  // Headline-language backstop (see selectHeadlineIndex): swap the first
  // reliably-`locale` job into the lead position (index 0) so it becomes both
  // the subject and the visually-first card. This only exchanges two
  // positions — the rest of shownJobs keeps its original rank order, and the
  // displaced job is NOT dropped, just no longer leads (its salary/location/
  // company data is still valid; only its fitness as a headline was in doubt).
  // A keyword naming a town: its jobs come first (rankEmailJobs), so the
  // headline leaves the town only when no title there is in the reader's language.
  const inTown = townPreference ? createTownMatcher(townPreference.towns) : null;
  const inTownCount = inTown ? shownJobs.filter(inTown).length : 0;
  const townNote = inTown && inTownCount < shownJobs.length
    ? s.townFill(
      townPreference.towns.map((town) => town.label).join(', '),
      townPreference.cantons.map((code) => getCantonDisplayName(code, locale)),
      inTownCount > 0,
    )
    : '';
  const headlineIdx = selectHeadlineIndex(shownJobs, locale);
  if (headlineIdx > 0) {
    [shownJobs[0], shownJobs[headlineIdx]] = [shownJobs[headlineIdx], shownJobs[0]];
  }
  // The visible card order is the source of truth for the impression position.
  // Mutating the per-email clones also lets the post-send manifest use the same
  // positions after the headline-language backstop swaps two cards.
  if (rankingContext) {
    shownJobs.forEach((job, index) => {
      if (job?.ranking) job.ranking = { ...job.ranking, position: index + 1 };
    });
  }

  // Subject: lead with the most relevant job (LinkedIn-style personalization).
  // Format: "🔔 {title} at {company}" or "🔔 {title} at {company} (+N more)"
  // Capped at 78 characters total. Non-empty subjects are deliberately
  // item-specific and contain no novelty claim; the hero/preheader below carry
  // the explicit new-vs-selected wording.
  const SUBJECT_MAX = 78;
  // Truncate at the last word boundary before max chars and strip dangling punctuation.
  // This avoids ugly mid-word ellipses like "Revisori dei conti, esperti tecnici…".
  const truncateAtWord = (str, max) => {
    if (str.length <= max) return str;
    const slot = str.slice(0, max - 1); // reserve 1 char for the ellipsis
    const lastSpace = slot.lastIndexOf(' ');
    // If a sensible word boundary exists past 50% of the slot, cut there;
    // otherwise hard-cut to avoid producing a 2-character title.
    let cut = lastSpace > Math.floor(max * 0.5) ? slot.slice(0, lastSpace) : slot;
    // Balance brackets: if the cut left an unmatched "(" / "[" \u2014 e.g. truncating
    // inside a "(100%)" or "(m/w/d)" suffix produced "\u2026 Portafogli (100%" \u2014 drop
    // the dangling fragment so the subject never emits an unbalanced "(100%\u2026".
    const opens = (cut.match(/[([]/g) || []).length;
    const closes = (cut.match(/[)\]]/g) || []).length;
    if (opens > closes) {
      const lastOpen = Math.max(cut.lastIndexOf('('), cut.lastIndexOf('['));
      if (lastOpen > Math.floor(max * 0.4)) cut = cut.slice(0, lastOpen);
    }
    // Drop trailing punctuation AND any dangling function word — the shared
    // peel, so an alert subject never ends on "… esperti tecnici per".
    cut = peelDanglingClauseTail(cut);
    return cut + '\u2026';
  };
  // Strip filler prefixes the crawler / AI translator sometimes prepends to job
  // titles ("Posizione aperta:", "Open position:", "Job opening:", "Open role:")
  // and uppercase the first character so cards never display "addetti..." or
  // "Posizione aperta: consulente..." — both seen live in the latest test send.
  const cleanTitle = (raw) => {
    let t = String(raw || '').trim();
    t = t.replace(/^(?:posizione\s+aperta|posto\s+vacante|annuncio\s+aperto|open\s+(?:position|role|job|posting)|job\s+opening|stellenausschreibung|offene\s+stelle|poste\s+ouvert|offre\s+ouverte)\s*:?\s*/i, '');
    if (t && /[a-zà-ÿ]/i.test(t[0])) {
      t = t.charAt(0).toLocaleUpperCase(locale === 'it' ? 'it-CH' : locale) + t.slice(1);
    }
    return t || raw;
  };
  // Strip Swiss workload (Pensum) and gender markers from a title for the SUBJECT
  // line ONLY — "(100%)", "(80-100%)", "(m/w/d)", "(w/m)" carry no value in a
  // space-constrained subject and used to overflow it and get truncated mid-token
  // into a dangling "(100%…" (reported live). Job CARDS keep these (more room; the
  // workload % is genuinely useful there).
  const stripTitleNoise = (raw) => {
    const original = String(raw || '').trim();
    let t = original
      // Workload: (100%), (80 %), (80-100%), (ca. 60–100 %).
      .replace(/\s*\(\s*(?:ca\.?\s*)?\d{1,3}\s*(?:[–—-]\s*\d{1,3}\s*)?%\s*\)/gi, '')
      // Gender markers: (m/w/d) (w/m) (f/h) (h/f) (m/f/d) (m/w/x) — slash/dash sep.
      .replace(/\s*\(\s*[mwfdhx](?:\s*[/\-]\s*[mwfdhx])+\s*\)/gi, '')
      // Collapse leftover double spaces and any dangling trailing separator.
      .replace(/\s{2,}/g, ' ')
      .replace(/\s*[-–—|·,]\s*$/, '')
      .trim();
    return t || original;
  };
  let subject;
  if (matchedJobs.length === 0) {
    subject = `${s.subjectNew(matchedJobs.length)} ${s.subjectFor}: ${subjectLabel}`;
  } else {
    const topJob = shownJobs[0];
    const topTitle = stripTitleNoise(cleanTitle(topJob.titleByLocale?.[locale] || topJob.titleByLocale?.it || topJob.title || s.fallbackTitle));
    const topCompany = (topJob.company || '').trim();
    const extra = shownJobs.length - 1;
    const bell = '\ud83d\udd14';
    const suffix = extra > 0 ? ` (+${extra} ${s.more})` : '';
    // Build: "🔔 {title} at {company}{suffix}"
    const atPart = topCompany ? ` ${s.at} ${topCompany}` : '';
    let candidate = `${bell} ${topTitle}${atPart}${suffix}`;
    if (candidate.length > SUBJECT_MAX) {
      // Step 1: drop the company — preserves the full title (the most informative
      // part) when the company name is too long. "🔔 Assistente di studio medico
      // (+57 altre offerte)" is far better than "🔔 Assistente di… presso EOC –
      // Ente Ospedaliero Cantonale (+57 altre offerte)".
      const noCompany = `${bell} ${topTitle}${suffix}`;
      if (noCompany.length <= SUBJECT_MAX) {
        candidate = noCompany;
      } else {
        // Step 2: title alone still too long — truncate it at a word boundary.
        // Need ≥10 chars of usable title; otherwise fall through to a hard cap.
        const fixed = `${bell} ${suffix}`;
        const room = SUBJECT_MAX - fixed.length;
        if (room >= 10) {
          const truncatedTitle = truncateAtWord(topTitle, room);
          candidate = `${bell} ${truncatedTitle}${suffix}`;
        } else {
          candidate = truncateAtWord(noCompany, SUBJECT_MAX);
        }
      }
      // Final defensive cap (handles edge cases where suffix itself is huge).
      if (candidate.length > SUBJECT_MAX) {
        candidate = truncateAtWord(candidate, SUBJECT_MAX);
      }
    }
    subject = candidate;
  }
  // The body/preheader stay identical across arms. Only the subject changes,
  // and the control is the exact subject built above so the experiment can be
  // disabled without changing production copy.
  const renderedSubject = renderJobAlertSubject({
    variant: subjectExperiment?.variant || 'control',
    locale,
    controlSubject: subject,
    shownCount: shownJobs.length,
    keyword,
    locationLabel,
    subjectLabel,
    useNewCopy,
  });
  subject = discoveryCopy ? discoveryCopy.title : renderedSubject.subject;

  // Brand colors (aligned with newsletter-template.mjs)
  const BRAND_ORANGE = '#f97316';
  const BRAND_DARK = '#0f172a';
  const LIGHT_BG = '#f1f5f9';
  const WHITE = '#ffffff';
  const MUTED = '#64748b';        // 4.76:1 on WHITE/CARD_BG — fine on the light sections that use it
  const CARD_BG = '#f8fafc';
  // #5714 item 1 (follow-up of #5707, review of #5697): the dark footer below
  // (background: BRAND_DARK) reused MUTED unchanged — 3.75:1 there, below AA
  // (4.5:1) for its 11-12px text, the same low-contrast pattern the review
  // flagged on `unsubAllUrl`. `#94a3b8` was already the value that ONE link
  // used correctly on this background (6.96:1); this names it and applies it
  // to the rest of the same footer instead of leaving one line fixed and its
  // neighbours (and the "joke" text right next to the unsubscribe link) at a
  // contrast that fails the same test.
  const MUTED_ON_DARK = '#94a3b8';

  const alertUtm = {
    utmSource: 'job_alert',
    utmMedium: 'email',
    utmCampaign: `alert_${alert.id}`,
  };
  const utmBase = `utm_source=job_alert&utm_medium=email&utm_campaign=${alertUtm.utmCampaign}`;
  const unsubscribeUrl = makeAlertUnsubscribeUrl(alert.id, alert.email);
  const unsubAllUrl = makeAllAlertsUnsubscribeUrl(alert.email);

  // ── Two wrappers, because two kinds of destination (#5725) ────────────────
  //
  // Both add the campaign parameters; the shared builder's fail-closed allowlist
  // decides which links also carry the `ne`/`ac` autologin pair. Job pages and
  // listings are in it. `wrapJobUrl` additionally declares its cards gated, so a
  // card whose URL falls outside the job-board sections keeps the pair too.
  const wrapPublicUrl = (rawUrl) => makeAuthenticatedUrl(rawUrl, alert.email, autologinCode, alertUtm);
  const wrapJobUrl = (rawUrl) => makeAuthenticatedUrl(rawUrl, alert.email, autologinCode, {
    ...alertUtm,
    sessionGated:
      'job detail page — components/community/JobBoard.tsx renders the sign-in gate '
      + 'instead of the listing when hasAccess is false',
  });
  // The shared closing blocks build their own links (the concierge page among
  // them, which differs for a signed-in reader); sign those in the perimeter.
  const signExtras = (block) => signAutologinHrefs(block, alert.email, { autologinCode, ...alertUtm });
  // "Manage alerts" points to the user's preferences page (which has alert controls),
  // NOT the job board landing — the job board has no alert-management UI.
  // Inside the perimeter by destination (`newsletter-preferences`), so it needs
  // no declaration: it is the one link #5725 leaves untouched.
  const manageUrl = wrapPublicUrl(`${preferencesUrl}&${utmBase}`);
  // The Switzerland-wide board: in the perimeter, its listings sit behind the
  // same sign-in gate.
  const allJobsUrl = wrapPublicUrl(`${BASE_URL}${localizedJobBoardPath}/?${utmBase}`);

  const jobCards = shownJobs.map((job, i) => {
    const title = cleanTitle(job.titleByLocale?.[locale] || job.titleByLocale?.it || job.title || s.fallbackTitle);
    const company = job.company || '';
    const rawLocation = job.location || job.addressLocality || '';
    const location = rawLocation.replace(/^[-\u2013\u2014\s]+/, '').trim();
    const jobUrl = jobPageUrl(job, locale);
    let rawJobUrl = jobUrl ? `${jobUrl}?${utmBase}` : BASE_URL;
    if (rankingContext && jobUrl) {
      rawJobUrl = appendJobRankingParams(rawJobUrl, {
        jobId: stableJobId(job),
        surface: 'job_alert',
        surfaceId: alert.id,
        deliveryId: rankingContext.deliveryId,
        position: i + 1,
        variant: rankingContext.variant,
        alertId: alert.id,
        rankingScore: job.ranking?.rankingScore,
        relevanceScore: job.ranking?.relevanceScore,
      });
    }
    const url = wrapJobUrl(rawJobUrl);
    const avatar = resolveAvatarSrc(job);
    const card = renderBrandJobCard({
      title,
      company,
      location,
      logoUrl: avatar?.src || '',
      contract: job.contract || '',
      salaryMin: job.salaryMin,
      salaryMax: job.salaryMax,
      salaryCurrency: job.salaryCurrency,
      baseSalary: job.baseSalary,
      firstSeenAt: job.firstSeenAt || job.postedDate || '',
      isNew: isActuallyNewJob(job, nowMs),
      locale,
      newLabel: s.newBadge,
      url,
    });
    return `<tr><td style="padding:0 0 10px;">${card}</td></tr>`;
  }).join('');

  const filterParts = [];
  // CompanyAlert (#5012 phase 2): the followed employer IS the filter, and it
  // must be named FIRST. A company-pinned alert has no keywords, no locations
  // and no sectors, so this block used to fall through to `s.allOffers` \u2014 the
  // email told a user who had followed one employer that its filter was
  // "tutte le offerte". Read from the shown jobs (correctly-cased display
  // name) with the persisted slug as the fallback.
  if (alert.specificCompanyKey) {
    const pinnedCompanyName = String(shownJobs[0]?.company || '').trim()
      || String(alert.specificCompanyKey).split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    filterParts.push(pinnedCompanyName);
  }
  if (keyword) filterParts.push(keyword);
  if (alert.locations?.length > 0) filterParts.push(alert.locations.join(', '));
  if (alert.sectors?.length > 0) filterParts.push(alert.sectors.join(', '));
  const filterLabel = filterParts.length > 0 ? filterParts.join(' \u00b7 ') : s.allOffers;
  const filterSummary = escHtml(filterLabel);

  const html = `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>Job Alert \u2014 Frontaliere Ticino</title>
  <style>
    body{margin:0;padding:0;background:${LIGHT_BG};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%;}
    table{border-collapse:collapse;}
    @media only screen and (max-width:620px){
      .outer-table{width:100%!important;}
      .section-pad{padding-left:16px!important;padding-right:16px!important;}
    }
  </style>
</head>
<body>
  ${renderEmailPreview(s.preheader(shownJobs.length, subjectLabel, useNewCopy))}
  <table width="100%" cellpadding="0" cellspacing="0" style="background:${LIGHT_BG};">
    <tr><td align="center" style="padding:0;">
      <table class="outer-table" width="620" cellpadding="0" cellspacing="0" style="width:100%;max-width:620px;">

        <!-- Top bar -->
        <tr><td style="background:${BRAND_DARK};padding:14px 28px;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="font-size:15px;font-weight:800;color:${WHITE};letter-spacing:-0.3px;">
                <span style="color:${BRAND_ORANGE};">\u25cf</span> Frontaliere Ticino
              </td>
              <td align="right" style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1px;">
                <a target="_blank" rel="noopener noreferrer" href="${manageUrl}" style="color:${BRAND_ORANGE};text-decoration:none;">${s.manageAlerts}</a>
              </td>
            </tr>
          </table>
        </td></tr>

        <!-- Hero -->
        <tr><td style="background:${BRAND_DARK};padding:20px 28px 28px;" class="section-pad">
          <div style="font-size:22px;font-weight:800;color:${WHITE};margin:0;">${s.heroTitle(shownJobs.length, useNewCopy)}</div>
          <div style="font-size:13px;color:${MUTED_ON_DARK};margin-top:6px;">${s.filters}: ${filterSummary}</div>
        </td></tr>

        <!-- Section header -->
        <tr><td class="section-pad" style="background:${WHITE};padding:24px 28px 8px;">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:2px;color:${BRAND_ORANGE};font-weight:700;margin:0 0 2px;">${s.sectionLabel}</div>
          <div style="font-size:18px;font-weight:800;color:${BRAND_DARK};margin:0;">${s.sectionTitle}</div>
          <div style="font-size:13px;color:${MUTED};margin:4px 0 0;">${s.sectionDesc}</div>${townNote
    ? `\n          <div style="font-size:13px;color:${BRAND_DARK};margin:10px 0 0;">${escHtml(townNote)}</div>`
    : ''}
        </td></tr>

        <!-- Job cards -->
        <tr><td class="section-pad" style="background:${WHITE};padding:8px 28px 20px;">
          <table width="100%" cellpadding="0" cellspacing="0">
            ${jobCards}
            <tr><td style="text-align:center;padding-top:14px;">
              <a target="_blank" rel="noopener noreferrer" href="${allJobsUrl}" style="display:inline-block;background:transparent;border:2px solid ${BRAND_ORANGE};color:${BRAND_ORANGE};font-weight:700;font-size:13px;text-decoration:none;padding:11px 28px;border-radius:8px;">${s.viewAll}</a>
            </td></tr>
          </table>
        </td></tr>

        <!-- Recommended (revenue) block — config-driven affiliate/sponsor slot
             (#4450/#4449 "every email carries a revenue block"). Job-alert
             recipients are jobs-interested by definition. Renders only when a
             partner/sponsor is active (never an empty box). -->
        ${signExtras(renderRecommendedBlock({
          locale,
          interest: 'jobs',
          acquisitionSource: alert.acquisitionSource || alert.source || null,
          campaign: 'jobalert',
        }))}

        <!-- Closer (aligned with newsletter) -->
        <tr><td class="section-pad" style="background:${WHITE};padding:0 28px 20px;">
          <div style="background:${CARD_BG};border-radius:12px;padding:18px 20px;text-align:center;">
            <div style="font-size:14px;color:#334155;line-height:1.5;margin:0 0 8px;">${s.closer}</div>
            <div style="font-size:12px;color:${BRAND_ORANGE};font-weight:700;">${s.closerSign}</div>
          </div>
        </td></tr>

        ${signExtras(renderEmailEngagementBanners({ locale, includeAutomation: !recommendationOwnsAutomation }))}

        <!-- Footer (dark, aligned with newsletter) -->
        <tr><td style="background:${BRAND_DARK};padding:28px;text-align:center;">
          <div style="font-size:11px;color:${MUTED_ON_DARK};margin:0 0 14px;line-height:1.5;">
            ${s.intendedFor(escHtml(alert.email), filterSummary)}
          </div>
          <div style="font-size:12px;color:${MUTED_ON_DARK};margin:4px 0;">
            <a target="_blank" rel="noopener noreferrer" href="${manageUrl}" style="color:${BRAND_ORANGE};text-decoration:underline;font-weight:600;">${s.manageAlerts}</a>
          </div>
          <div style="font-size:12px;color:${MUTED_ON_DARK};margin:4px 0;">
            ${s.unsubThis(filterLabel)} <a target="_blank" rel="noopener noreferrer" href="${unsubscribeUrl}" style="color:${BRAND_ORANGE};text-decoration:underline;">${s.unsubThisLink}</a>
          </div>
          <div style="font-size:12px;color:${MUTED_ON_DARK};margin:4px 0;">
            <a target="_blank" rel="noopener noreferrer" href="${unsubAllUrl}" style="color:${MUTED_ON_DARK};text-decoration:underline;">${s.unsubAll}</a> ${s.unsubJoke}
          </div>
          <!-- #5714 item 1: #475569 measured 2.36:1 on BRAND_DARK \u2014 the worst
               offender in this footer, below even the MUTED-on-dark case above. -->
          <div style="font-size:12px;color:${MUTED_ON_DARK};margin-top:12px;">\u00a9 ${new Date().getFullYear()} Frontaliere Ticino \u00b7 0% spam, 100% frontaliere</div>
          <div style="font-size:11px;color:${MUTED_ON_DARK};margin-top:6px;">${escHtml(dataControllerFooterLine(locale))}</div>
        </td></tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;

  // Keep every visible detail and destination in both alternatives, including
  // salary/contract chips, the selected recommendation and unsubscribe links.
  // Rendering the complete HTML once also avoids selecting a different sponsor
  // when building the text alternative.
  const text = htmlToText(html);

  return {
    subject,
    html,
    text,
    unsubscribeUrl,
    subjectVariant: discoveryMode ? 'control' : renderedSubject.variant,
    subjectFreshnessQualified: discoveryMode ? false : renderedSubject.freshnessQualified,
  };
}

function escHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Send via email cascade (multi-provider) ──────────────────

// Riferimento Maileroo (opens/clicks senza destinatario nel payload, vedi
// functions/src/lib/mailerooRef.js). Lo scrive UNA volta sola il wrapper di
// scripts/lib/email-cascade.mjs, che il sender configura con
// `mailerooRefChannel: 'job-alert'` (stesso documento: id = messageId, campi
// email normalizzata, campaign_id 'job-alert', is_job_alert true). Fino al
// perf-plan PR 4a questo file lo riscriveva identico a ogni email: ~2,6k scritture
// ridondanti per run. Vale sia per l'invio sia per la coda di retry.

// Job-alert delivery record (#3798 report accuracy): mirrors send-newsletter.mjs's
// persistDelivery, but keyed by alertId instead of campaignId — writes under
// job_alert_subscribers/{email}/campaign_deliveries/{buildDeliveryDocId(deliveryId,
// email)} so scripts/report-send-hour-impact.mjs's collectionGroup('campaign_deliveries')
// query (previously job-alert-blind — job alerts only wrote alert_deliveries, a
// differently-named/shaped subcollection) sees per-user send-time outcomes for
// job alerts too. Used by both the first-send (sendBatch) and retry
// (processRetryQueue) paths, same as the Maileroo ref writer above.
/**
 * Il record di consegna di un invio accettato: dove va e cosa contiene. Separato
 * dalla scrittura (perf-plan PR 4b) perche' lo stesso record viaggia sia da solo
 * (`persistJobAlertDelivery`) sia dentro il commit del finalize.
 *
 * @returns {Promise<{ref: object, data: object, options: object}|null>} null senza destinatario
 */
export async function buildJobAlertDeliveryWrite(item, sendResult, acceptedAt = new Date()) {
  const email = item.recipient?.email?.toLowerCase().trim();
  const alertId = String(item.meta?.alertId || '').trim();
  const consentProof = item.meta?.consentProof || null;
  if (!email) return null;
  const db = await getFirestoreAdmin();
  const rankingDeliveryId = item.meta?.rankingDeliveryId || null;
  const consentCheckedAt = consentProof?.checkedAt || null;
  const providerAttemptStartedAt = sendResult?.providerAttemptStartedAt ?? null;
  // A successful provider send must remain observable even if an upstream
  // item lost its alert id. The null campaign_id keeps attribution closed;
  // the provider id/time fallback prevents two unknown sends collapsing into
  // one Firestore document and lets the exporter report missingAlertId.
  const deliveryKey = rankingDeliveryId || alertId || uniqueUnknownFallback(sendResult?.messageId, acceptedAt.toISOString());
  const deliveryDocId = buildDeliveryDocId(deliveryKey, email);
  return {
    ref: db.collection('job_alert_subscribers').doc(email)
      .collection('campaign_deliveries').doc(deliveryDocId),
    options: { merge: true },
    data: {
      email,
      campaign_id: alertId || null,
      ranking_delivery_id: rankingDeliveryId,
      ranking_variant: item.meta?.rankingVariant || null,
      recommendation_mode: item.meta?.discoveryMode ? 'discovery' : 'targeted',
      discovery_delivery_id: item.meta?.discoveryClaim?.deliveryId || null,
      subject_experiment: item.meta?.subjectExperiment || null,
      subject_experiment_active: item.meta?.subjectExperimentActive === true,
      subject_experiment_period: item.meta?.subjectExperimentPeriod || null,
      subject_variant: item.meta?.subjectVariant || null,
      subject_line: item.meta?.subject || null,
      subject_freshness_qualified: item.meta?.subjectFreshnessQualified ?? null,
      // Lean manifest only (job_id, position, scores): the full job objects stay
      // in memory on item.meta.rankingJobs for recordJobEmailImpressions and the
      // retry queue. Storing them here cost ~200 KB per delivery document.
      ranking_jobs: buildRankingJobsManifest(item.meta?.rankingJobs),
      message_id: sendResult?.messageId || null,
      provider: sendResult?.provider || null,
      // Per-user send-time (#3798): scheduledFor is the cascade's authoritative
      // outcome (null when provider didn't honor/support scheduling), not just
      // what was requested. sendTimeSource carries WHY it was requested
      // (personal/global) — absent entirely for retries, which never resolve one.
      scheduled_for: sendResult?.scheduledFor ?? null,
      send_time_source: item.meta?.sendTimeSource ?? null,
      outcome_contract_version: L4_DELIVERY_CONTRACT_VERSION,
      provider_attempt_started_at: providerAttemptStartedAt,
      consent_checked: consentProof ? true : null,
      consent_allowed: consentProof ? consentProof.allowed === true : null,
      consent_basis: consentProof?.basis || null,
      consent_checked_at: consentCheckedAt,
      is_operator_verification: !!item.meta?.isOperatorVerification,
      sent_at: acceptedAt,
    },
  };
}

export async function persistJobAlertDelivery(item, sendResult, acceptedAt = new Date()) {
  try {
    const write = await buildJobAlertDeliveryWrite(item, sendResult, acceptedAt);
    if (write) await write.ref.set(write.data, write.options);
  } catch (e) {
    console.warn('⚠️ Job-alert delivery persist failed:', redactEmailAddresses(e?.message));
  }
}

let l4StoredWatermarkMs = Infinity;
let l4EarliestAcceptedAttemptMs = Infinity;
let l4WatermarkWrite = null;
let l4WatermarkRetryAfter = 0;

async function flushL4DeliveryWatermark() {
  try {
    const db = await getFirestoreAdmin();
    const ref = db.doc(L4_DELIVERY_WATERMARK_PATH);
    while (l4EarliestAcceptedAttemptMs < l4StoredWatermarkMs) {
      const candidate = l4EarliestAcceptedAttemptMs;
      const persisted = await db.runTransaction(async (tx) => {
        const snapshot = await tx.get(ref);
        const providerAttempt = new Date(candidate);
        if (!snapshot.exists) {
          tx.create(ref, {
            outcome_contract_version: L4_DELIVERY_CONTRACT_VERSION,
            provider_attempt_started_at: providerAttempt,
          });
          return candidate;
        }

        const data = snapshot.data();
        const storedMs = data?.provider_attempt_started_at?.toMillis?.();
        if (data?.outcome_contract_version !== L4_DELIVERY_CONTRACT_VERSION
            || !Number.isFinite(storedMs) || storedMs <= 0) {
          throw new Error('Invalid L4 delivery watermark');
        }
        if (storedMs <= candidate) return storedMs;
        tx.update(ref, { provider_attempt_started_at: providerAttempt });
        return candidate;
      });
      l4StoredWatermarkMs = persisted;
      // An earlier attempt can finish during the transaction. Compare the
      // latest in-process minimum again before releasing the shared lock.
    }
  } catch {
    l4WatermarkRetryAfter = Date.now() + 60_000;
    console.warn('⚠️ L4 delivery watermark write failed; a later accepted delivery will retry.');
  } finally {
    l4WatermarkWrite = null;
  }
}

async function recordL4DeliveryWatermark(providerAttemptStartedAt, acceptedAt) {
  if (!(providerAttemptStartedAt instanceof Date) || !(acceptedAt instanceof Date)) return;
  const attemptMs = providerAttemptStartedAt.getTime();
  const acceptedMs = acceptedAt.getTime();
  if (!Number.isFinite(attemptMs) || !Number.isFinite(acceptedMs) || attemptMs <= 0 || attemptMs > acceptedMs) return;
  l4EarliestAcceptedAttemptMs = Math.min(l4EarliestAcceptedAttemptMs, attemptMs);
  if (l4EarliestAcceptedAttemptMs >= l4StoredWatermarkMs || Date.now() < l4WatermarkRetryAfter) return;
  l4WatermarkWrite ??= flushL4DeliveryWatermark();
  await l4WatermarkWrite;
}

// sendEmailCascade accepts a single onSent callback — compose both post-send
// side effects here so both call sites (sendBatch, processRetryQueue) wire the
// same behavior via one named reference.
async function onSentComposed(item, sendResult, providerAcceptedAt) {
  // The cascade captures this before any post-send bookkeeping (including the
  // Maileroo ref write). Direct callers without that context retain a safe fallback.
  const acceptedAt = providerAcceptedAt instanceof Date && Number.isFinite(providerAcceptedAt.getTime())
    ? providerAcceptedAt
    : new Date();
  if (!item.meta?.isOperatorVerification) {
    await recordL4DeliveryWatermark(sendResult?.providerAttemptStartedAt, providerAcceptedAt);
  }
  if (item.meta?.discoveryClaim) {
    try {
      const db = await getFirestoreAdmin();
      await finalizeDiscoveryDelivery(db, item.recipient.email, item.meta.discoveryClaim, sendResult);
    } catch (error) {
      // Keep pending: an accepted provider call must never be retried because
      // its bookkeeping failed. The durable claim requires reconciliation.
      console.warn('⚠️ Discovery outcome persistence failed; claim retained:', redactEmailAddresses(error?.message));
    }
  }
  // Perf-plan PR 4b: il record di consegna viaggia nello STESSO commit del
  // finalize dell'alert, invece di una scrittura sequenziale a parte. Un invio di
  // verifica operatore non finalizza nulla: il record si scrive da solo, come prima.
  let deliveryWrite = null;
  if (!item.meta?.isOperatorVerification) {
    try {
      deliveryWrite = await buildJobAlertDeliveryWrite(item, sendResult, acceptedAt);
    } catch (error) {
      console.warn('⚠️ Job-alert delivery persist failed:', redactEmailAddresses(error?.message));
    }
  }
  if (!deliveryWrite) {
    await persistJobAlertDelivery(item, sendResult, acceptedAt);
    await finalizeJobAlertDeliveryAttempt(item, 'accepted', sendResult);
    return;
  }
  await finalizeJobAlertDeliveryAttempt(item, 'accepted', sendResult, { extraWrites: [deliveryWrite] });
}

// Throttle for both job-alert cascade calls (first send + retry queue). Run
// 35422626497 sent 1591 emails in 26.5 min = 1.0 email/s at concurrency 3:
// the cascade's default delayMs (1000) is spacing PER PROVIDER shared by all
// workers, and ~99% went to maileroo, so 1/s was the ceiling whatever the
// concurrency. Same scheme as the newsletter (NEWSLETTER_SEND_THROTTLE): 100ms
// base spacing, adaptive backoff on explicit 425/429 up to 1s, four workers,
// per-provider floors for cloudflare/resend (BULK_PROVIDER_MIN_INTERVAL_MS).
// Target >= 2.5 email/s. Dedup is per item: the cascade claims each item once
// and onSentComposed writes only that recipient's documents.
// Canale con cui il cascade registra il riferimento Maileroo dei job alert.
const JOB_ALERT_MAILEROO_REF_CHANNEL = 'job-alert';

const JOB_ALERT_SEND_THROTTLE = Object.freeze({
  concurrency: 4,
  delayMs: 100,
  adaptiveThrottle: Object.freeze({ stepMs: 100, maxDelayMs: 1000 }),
});

// Alert gia' aggiornati dal finalize `accepted` (update fuso, perf-plan PR 4a):
// il passo post-batch non li riscrive. Un alert il cui finalize non e' andato a
// buon fine resta fuori da questo insieme e riceve l'update standalone di sempre.
const fusedAlertUpdateKeys = new Set();

/** Solo per i test: l'update fuso dell'alert di questo item e' gia' stato scritto dal finalize? */
export function isAlertUpdateFused(item) {
  return fusedAlertUpdateKeys.has(jobAlertDeliveryKey(item));
}

function jobAlertDeliveryKey(item) {
  const email = String(item?.to || item?.recipient?.email || '').trim().toLowerCase();
  const alertId = String(item?.alertId || item?.meta?.alertId || '').trim();
  const jobs = Array.isArray(item?.meta?.rankingJobs)
    ? item.meta.rankingJobs
    : (Array.isArray(item?.sentJobs) ? item.sentJobs : []);
  const jobIds = jobs.map(jobDedupKey).filter(Boolean).sort();
  return jobIds.length > 0
    ? `${email}\u0000${alertId}\u0000${jobIds.join('\u0001')}`
    : `${email}\u0000${alertId}`;
}

function hasLiveProviderAttemptIntent(ledger, jobs, now = Date.now()) {
  const normalized = normalizeDeliveryLedger(ledger);
  return (Array.isArray(jobs) ? jobs : []).some((job) => {
    const entry = normalized[jobDedupKey(job)];
    return entry?.state === DELIVERY_STATES.AMBIGUOUS
      && entry.reason === 'provider-attempt-intent'
      && entry.at > 0
      && now - entry.at < CLAIM_TTL_MS;
  });
}

function createJobAlertDeliveryAttemptId(alertId, prefix = 'job-alert') {
  return `${prefix}:${Date.now()}:${randomUUID()}:${String(alertId || '').slice(0, 48)}`;
}

function jobAlertDeliveryLedgerContext(item) {
  return ledgerContext(item);
}

/**
 * Intent + finalize in WriteBatch con precondizione `lastUpdateTime` (perf-plan
 * PR 4b). Vedi scripts/lib/job-alert-batch-bookkeeping.mjs per le invarianti.
 * JOB_ALERT_BATCH_BOOKKEEPING=off (Remote Config, default `on`) ripristina la sola
 * transazione per email: il kill switch.
 */
export function resolveBatchBookkeepingEnabled(env = process.env) {
  return String(env.JOB_ALERT_BATCH_BOOKKEEPING ?? '').trim().toLowerCase() !== 'off';
}
const BATCH_BOOKKEEPING_ENABLED = resolveBatchBookkeepingEnabled();
const batchBookkeeper = createBatchBookkeeper({
  getDb: () => getFirestoreAdmin(),
  persistIntentTx: (item, provider) => persistJobAlertProviderAttemptTx(item, provider),
  finalizeTx: (item, outcome, provider, acceptedExtraFields) => finalizeJobAlertDeliveryAttemptTx(item, outcome, provider, acceptedExtraFields),
  onAcceptedFieldsApplied: (item) => fusedAlertUpdateKeys.add(jobAlertDeliveryKey(item)),
  metrics: jobAlertMetrics,
  warn: (line) => console.warn(line),
});

/**
 * Persist the retry-blocking intent before the first provider request. The
 * marker is written as ambiguous up front because the process can die between
 * this write and receiving a provider response; a fallback provider in the
 * same cascade is allowed to reuse the same attempt id.
 *
 * Il percorso veloce e' un WriteBatch con precondizione sullo snapshot caricato;
 * se non e' applicabile o fallisce si ripiega sulla transazione per email.
 */
async function persistJobAlertProviderAttempt(item, provider) {
  if (!BATCH_BOOKKEEPING_ENABLED) return persistJobAlertProviderAttemptTx(item, provider);
  return batchBookkeeper.requestIntent(item, provider);
}

async function beforeJobAlertProviderAttempt(item, provider) {
  const intentPersisted = await persistJobAlertProviderAttempt(item, provider);
  if (!intentPersisted) return { allowed: false, reason: 'delivery-ledger-blocked' };
  const consent = await ensureJobAlertConsentProof(item);
  if (consent.status !== 'allowed') {
    return { allowed: false, reason: `consent-${consent.status}` };
  }
  if (item.meta?.isOperatorVerification) return true;
  const checkedAtMs = Date.parse(item.meta?.consentProof?.checkedAt);
  if (!Number.isFinite(checkedAtMs)) return { allowed: false, reason: 'consent-unknown' };
  return {
    allowed: true,
    validFromMs: checkedAtMs,
    validUntilMs: checkedAtMs + L4_DELIVERY_CONSENT_WINDOW_MS,
  };
}

async function persistJobAlertProviderAttemptTx(item, provider) {
  if (item.meta?.isOperatorVerification) return true;
  const { ref, jobs, keys, claimId } = jobAlertDeliveryLedgerContext(item);
  const db = await getFirestoreAdmin();
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) return false;
    // La decisione e i campi vivono in job-alert-delivery-ledger.mjs: la stessa
    // logica serve la transazione per email e lo WriteBatch con precondizione.
    const intent = computeProviderIntent(snapshot.data() || {}, { jobs, keys, claimId, provider, now });
    if (!intent.allowed) return false;
    tx.update(ref, intent.fields);
    return true;
  }).then((allowed) => {
    // L'istante dell'intent, per riconoscere un finalize gia' applicato (vedi
    // finalizeJobAlertDeliveryAttemptTx). Fuori dalla transazione: puo' rieseguirsi.
    if (allowed && item.meta) item.meta.deliveryIntentAt = now;
    return allowed;
  });
}

/**
 * Finalize only the attempt that owns every rendered job. An accepted outcome
 * advances sentJobIds and clears the marker atomically; a definite rejection
 * clears it for a safe retry; an unknown outcome stays retry-blocking.
 */
async function finalizeJobAlertDeliveryAttempt(item, outcome, provider = {}, options = {}) {
  if (!BATCH_BOOKKEEPING_ENABLED) {
    try {
      return await finalizeJobAlertDeliveryAttemptTx(item, outcome, provider);
    } finally {
      for (const write of options.extraWrites || []) {
        try { await write.ref.set(write.data, write.options || {}); } catch (error) {
          console.warn('⚠️ Job-alert delivery persist failed:', redactEmailAddresses(error?.message));
        }
      }
    }
  }
  return batchBookkeeper.requestFinalize(item, outcome, provider, options);
}

async function finalizeJobAlertDeliveryAttemptTx(item, outcome, provider = {}, precomputedAcceptedFields = undefined) {
  if (item.meta?.isOperatorVerification) return false;
  const { ref, jobs, keys, claimId } = jobAlertDeliveryLedgerContext(item);
  const db = await getFirestoreAdmin();
  const now = Date.now();
  const state = String(outcome || '').trim().toLowerCase();
  if (!['accepted', 'ambiguous', 'failed'].includes(state)) {
    throw new Error(`Unsupported job-alert delivery outcome: ${outcome}`);
  }
  // Un solo update per alert inviato (perf-plan PR 4a): i campi che prima
  // scriveva il passo post-batch (lastMatchedAt, matchCount, cadence, ranking,
  // decay) entrano nell'update del finalize `accepted`. Si costruiscono UNA volta,
  // fuori dalla transazione, che puo' essere rieseguita dopo un conflitto.
  const acceptedExtraFields = state !== 'accepted'
    ? null
    : (precomputedAcceptedFields !== undefined
      ? precomputedAcceptedFields
      : (typeof item.meta?.buildAcceptedAlertFields === 'function' ? item.meta.buildAcceptedAlertFields(provider) : null));
  const intentAtMs = Number(item.meta?.deliveryIntentAt);
  const committed = await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw new Error('Job-alert document disappeared before delivery finalization.');
    const current = snapshot.data() || {};
    let fields;
    try {
      fields = computeDeliveryFinalize(current, {
        jobs, keys, claimId, outcome: state, provider, now, acceptedExtraFields,
      });
    } catch (error) {
      // Commit di esito incerto: il batch di finalize `accepted` puo' essere stato
      // scritto sul server mentre il client vedeva un errore. Il marcatore e' gia'
      // tolto e `sentJobIds` gia' avanzato: riapplicare i campi fusi
      // (`matchCount`/`ranking_stats` con `increment`, il decay) li conterebbe due
      // volte. Se la prova e' completa il finalize e' gia' avvenuto e non si riscrive
      // nulla; altrimenti resta l'errore.
      if (state === 'accepted' && deliveryFinalizeAlreadyApplied(current, { keys, intentAtMs })) {
        jobAlertMetrics.count('bookkeepingFinalizeAlreadyApplied');
        return true;
      }
      throw error;
    }
    tx.update(ref, fields);
    return true;
  });
  // Copre il percorso con il bookkeeping a batch spento (`finalizeTx` chiamata direttamente); col batch lo
  // segnala anche `requestFinalize` (idempotente: un Set).
  if (committed && acceptedExtraFields) fusedAlertUpdateKeys.add(jobAlertDeliveryKey(item));
  return committed;
}

async function onAmbiguousComposed(item, error) {
  if (item.meta?.discoveryClaim) {
    const db = await getFirestoreAdmin();
    await finalizeDiscoveryDelivery(db, item.recipient.email, item.meta.discoveryClaim, error, true);
  }
  await finalizeJobAlertDeliveryAttempt(item, 'ambiguous', error);
}

async function finalizeDefiniteFailuresFromCascadeError(error) {
  const partialFailures = Array.isArray(error?.partialResult?.failed)
    ? error.partialResult.failed
    : [];
  for (const item of partialFailures) {
    if (item?.ambiguousDelivery === true || item?.meta?.isOperatorVerification) continue;
    try {
      if (item?.meta?.discoveryClaim) {
        const db = await getFirestoreAdmin();
        await finalizeDiscoveryDelivery(db, item.recipient?.email, item.meta.discoveryClaim, item, true);
      }
      await finalizeJobAlertDeliveryAttempt(item, 'failed', item);
    } catch (cleanupError) {
      // Keep the durable attempt marker in place if cleanup itself cannot be
      // proved. The original cascade error remains the run's failure reason.
      console.warn('⚠️ Could not release a definite partial job-alert failure:', redactEmailAddresses(cleanupError?.message || cleanupError));
    }
  }
}

function hasIntentBeforeConsentStop(item) {
  return Number.isFinite(item?.meta?.deliveryIntentAt)
    && ['consent-denied', 'consent-unknown'].includes(item?.skipReason);
}

function retryableConsentStopItems(items) {
  return (Array.isArray(items) ? items : []).filter((item) =>
    item?.skipReason === 'consent-unknown'
    && hasIntentBeforeConsentStop(item)
    && !item.meta?.discoveryClaim
    && !item.meta?.isOperatorVerification);
}

async function finalizeIntentsBeforeConsentStops(items) {
  let unresolved = 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (!hasIntentBeforeConsentStop(item) || item?.meta?.isOperatorVerification) continue;
    const stop = {
      provider: item.provider,
      error: item.skipReason,
    };
    try {
      await finalizeJobAlertDeliveryAttempt(item, 'failed', stop);
      continue;
    } catch (firstError) {
      // The first finalize can fail after a transient batch/transaction error.
      // The same claim makes a second finalization idempotent; keep a real
      // concurrent/ambiguous ledger entry intact if ownership has changed.
      try {
        await finalizeJobAlertDeliveryAttempt(item, 'failed', stop);
      } catch (retryError) {
        unresolved += 1;
        console.warn(
          '⚠️ Could not release the delivery intent after retrying consent-stop cleanup:',
          redactEmailAddresses(retryError?.message || firstError?.message || retryError),
        );
      }
    }
  }
  if (unresolved > 0) throw new Error(`Could not finalize ${unresolved} delivery intent(s) after consent stops.`);
}

async function finalizeUnattemptedDiscoveryClaims(items, result, reason) {
  const represented = new Set([
    ...(Array.isArray(result?.sent) ? result.sent : []),
    ...(Array.isArray(result?.failed) ? result.failed : []),
    ...(Array.isArray(result?.ambiguous) ? result.ambiguous : []),
  ].map(jobAlertDeliveryKey));
  for (const item of items) {
    if (!item?.meta?.discoveryClaim || represented.has(jobAlertDeliveryKey(item))) continue;
    try {
      const db = await getFirestoreAdmin();
      await finalizeDiscoveryDelivery(
        db,
        item.recipient?.email,
        item.meta.discoveryClaim,
        { error: reason },
        true,
      );
    } catch (error) {
      console.warn('⚠️ Unattempted discovery claim could not be released:', redactEmailAddresses(error?.message || error));
    }
  }
}

async function sendBatch(emails) {
  // Use cascade for bulk sending
  const { sendEmailCascade, BULK_PROVIDER_MIN_INTERVAL_MS } = await import('./lib/email-cascade.mjs');

  const cascadeEmails = emails.map(e => {
    const deliveryAttemptId = e.deliveryAttemptId || createJobAlertDeliveryAttemptId(e.alertId);
    // Gmail FBL: Feedback-ID category:identifier:sender-name
    const feedbackHeader = { 'Feedback-ID': `job-alert:${e.alertId}:frontaliere-ticino` };
    // RFC 8058: List-Unsubscribe + List-Unsubscribe-Post for one-click unsubscribe
    const unsubHeaders = e.unsubscribeUrl ? {
      'List-Unsubscribe': `<${e.unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    } : {};
    return {
      payload: {
        from: FROM_EMAIL,
        to: [e.to],
        subject: e.subject,
        html: e.html,
        text: e.text,
        tags: [
          { name: 'type', value: 'job-alert' },
          { name: 'alert_id', value: e.alertId },
          { name: 'ranking_delivery_id', value: e.rankingDeliveryId || '' },
          { name: 'ranking_variant', value: e.rankingVariant || 'control' },
          { name: 'subject_experiment', value: e.subjectExperiment || JOB_ALERT_SUBJECT_EXPERIMENT_ID },
          { name: 'subject_variant', value: e.subjectVariant || 'control' },
        ],
        headers: { ...feedbackHeader, ...unsubHeaders },
        // Per-user send-time (#3798) — resolved per-recipient in main() above
        // and carried through on the pre-send item; omitted entirely (not
        // just null) when absent, matching email-cascade.mjs's own contract
        // for "no scheduling requested".
        ...(e.scheduledAt ? { scheduledAt: e.scheduledAt } : {}),
      },
      recipient: { email: e.to },
      deliveryRef: e.ref,
      meta: {
        type: 'job-alert',
        discoveryMode: e.discoveryMode === true,
        ...(e.discoveryClaim ? { discoveryClaim: e.discoveryClaim } : {}),
        alertId: e.alertId,
        deliveryAttemptId,
        rankingDeliveryId: e.rankingDeliveryId || null,
        rankingVariant: e.rankingVariant || 'control',
        rankingAffinityProfile: e.rankingAffinityProfile === true,
        rankingJobs: e.sentJobs || [],
        subject: e.subject || null,
        subjectExperiment: e.subjectExperiment || JOB_ALERT_SUBJECT_EXPERIMENT_ID,
        subjectExperimentActive: e.subjectExperimentActive === true,
        subjectExperimentPeriod: e.subjectExperimentPeriod || JOB_ALERT_SUBJECT_PERIOD_ID,
        subjectVariant: e.subjectVariant || 'control',
        subjectFreshnessQualified: e.subjectFreshnessQualified ?? null,
        sendTimeSource: e.sendTimeSource || null,
        consentProof: e.consentProof || null,
        alertSnapshot: e.alertSnapshot || null,
        // Update fuso dell'alert inviato (perf-plan PR 4a): lo costruisce main(),
        // lo scrive il finalize `accepted`.
        buildAcceptedAlertFields: typeof e.buildAcceptedAlertFields === 'function' ? e.buildAcceptedAlertFields : null,
        // is_operator_verification (#3798 report accuracy): ALLOWED_EMAILS set means
        // an operator verification run (parallel send-newsletter.mjs's mode==='test')
        // targeting specific recipient(s), not real subscriber traffic — flagged so
        // report-send-hour-impact.mjs can exclude it.
        isOperatorVerification: !!ALLOWED_EMAILS,
      },
    };
  });

  let result;
  try {
    result = await sendEmailCascade(cascadeEmails, {
      ...JOB_ALERT_SEND_THROTTLE,
      mailerooRefChannel: JOB_ALERT_MAILEROO_REF_CHANNEL,
      providerMinIntervalMs: BULK_PROVIDER_MIN_INTERVAL_MS,
      onSent: onSentComposed,
      onAmbiguous: onAmbiguousComposed,
      beforeProviderAttempt: beforeJobAlertProviderAttempt,
      quiet: true,
    });
  } catch (error) {
    await finalizeDefiniteFailuresFromCascadeError(error);
    let consentIntentsReleased = false;
    try {
      await finalizeIntentsBeforeConsentStops(error?.partialResult?.skipped);
      consentIntentsReleased = true;
    } catch (cleanupError) {
      console.warn('⚠️ Could not release a delivery intent after a consent stop:', redactEmailAddresses(cleanupError?.message || cleanupError));
    }
    await finalizeUnattemptedDiscoveryClaims(cascadeEmails, error?.partialResult, 'cascade-aborted-before-provider');
    const partialResult = error?.partialResult;
    const definitePartialFailures = [
      ...(Array.isArray(partialResult?.failed)
        ? partialResult.failed.filter((item) => item?.ambiguousDelivery !== true)
        : []),
      ...(consentIntentsReleased ? retryableConsentStopItems(partialResult?.skipped) : []).map((item) => ({
        ...item,
        error: item.skipReason,
      })),
    ];
    if (definitePartialFailures.length > 0) {
      try {
        await enqueueFailedEmails(await getFirestoreAdmin(), definitePartialFailures);
      } catch (queueError) {
        console.warn('⚠️ Could not queue definite failures from a partial cascade result:', redactEmailAddresses(queueError?.message || queueError));
      }
    }
    throw error;
  }
  await finalizeIntentsBeforeConsentStops(result.skipped);
  noteCascadeResult(result);
  await finalizeUnattemptedDiscoveryClaims(cascadeEmails, result, 'delivery-ledger-blocked-before-provider');

  // Discovery has a durable claim, not the historical queue's date-based retry.
  // A timeout/missing acknowledgement stays unknown and cannot send again.
  const discoveryOutcomes = partitionDiscoveryOutcomes(result);
  for (const item of discoveryOutcomes.failedItems) {
    if (!item.meta?.discoveryClaim) continue;
    try {
      const db = await getFirestoreAdmin();
      await finalizeDiscoveryDelivery(db, item.recipient.email, item.meta.discoveryClaim, item, true);
      if (item.ambiguousDelivery !== true) {
        await finalizeJobAlertDeliveryAttempt(item, 'failed', item);
      }
    } catch (error) {
      console.warn('⚠️ Discovery failure persistence failed; pending claim retained:', redactEmailAddresses(error?.message));
    }
  }
  // A failed consent lookup prevented a provider request. Retry only after
  // the delivery intent is released and recheck consent for the next request.
  const retryableConsentStops = retryableConsentStopItems(result.skipped);
  const failedItems = [...discoveryOutcomes.failedItems, ...retryableConsentStops.map((item) => ({
    ...item,
    error: item.skipReason,
  }))];
  const definiteFailedItems = result.failed.filter((item) => item.ambiguousDelivery !== true);
  for (const item of definiteFailedItems) {
    if (item.meta?.discoveryClaim || item.meta?.isOperatorVerification) continue;
    await finalizeJobAlertDeliveryAttempt(item, 'failed', item);
  }
  const providerAccepted = discoveryOutcomes.confirmed;
  // sendEmailCascade always supplies `accepted`; the fallback keeps this
  // boundary compatible with older callers and deterministic test doubles that
  // expose only `sent`/`failed`/`ambiguous`.
  const confirmed = (Array.isArray(result.accepted) ? result.accepted : providerAccepted)
    .filter((item) => item?.ack !== 'unidentifiable'
      && item?.ambiguousDelivery !== true
      && typeof item?.provider === 'string' && item.provider.trim().length > 0
      && typeof item?.messageId === 'string' && item.messageId.trim().length > 0);
  const skippedCount = Math.max(0, cascadeEmails.length - result.sent.length - result.failed.length);
  const nonRetryableSkippedCount = Math.max(0, skippedCount - retryableConsentStops.length);
  // Per-user send-time observability (#3798 follow-up): the cascade returns
  // the authoritative scheduledFor per item (sent[i] === { ...cascadeEmail,
  // ...result }, see sendEmailCascade in email-cascade.mjs) — a provider may
  // not honor the requested scheduledAt, so this is what actually happened,
  // not just what was requested. Capture it here, keyed by recipient email, so
  // the post-send Firestore writes in main() can persist it (last_scheduled_for
  // / last_send_time_source) instead of silently discarding it.
  const scheduleOutcomes = new Map();
  for (const item of confirmed) {
    const email = (item.recipient?.email || '').toLowerCase();
    if (!email) continue;
    scheduleOutcomes.set(email, {
      scheduledFor: item.scheduledFor ?? null,
      sendTimeSource: item.meta?.sendTimeSource ?? item.sendTimeSource ?? null,
      // Which provider actually carried it (`sent[i] === {...cascadeEmail,
      // ...result}`, and `result.provider` is what the cascade's Maileroo ref writer already
      // reads above). The cadence engine needs it: Cloudflare has no webhook at
      // all, so a send it carried can produce neither an open nor a click, and
      // counting that silence would demote — and eventually retire — people for
      // OUR blind spot (#5705 §4.3, ENGAGEMENT_BLIND_PROVIDERS).
      provider: item.provider ?? null,
    });
  }

  return {
    // Discovery acknowledgements without a durable ID are counted as unknown;
    // raw accepted keys below still protect their jobs from being recommended again.
    sent: providerAccepted.length,
    sentDeliveryKeys: new Set(result.sent.map(jobAlertDeliveryKey)),
    confirmedDeliveryKeys: new Set(confirmed.map(jobAlertDeliveryKey)),
    persistFailedItems: confirmed.filter((item) => item.persistFailed),
    // The funnel's failure row includes transport-ambiguous and ledger-blocked
    // items too; enqueueFailedEmails applies the stricter retryable filter.
    failed: failedItems.length + nonRetryableSkippedCount,
    failedItems,
    scheduleOutcomes,
    ambiguous: discoveryOutcomes.ambiguous,
    discoveryUnknown: discoveryOutcomes.discoveryUnknown,
    providerBreakdown: result.providerBreakdown ?? {},
  };
}

// ── Retry queue: enqueue failed emails ──────────────────────

async function enqueueFailedEmails(db, failedItems) {
  if (failedItems.length === 0) return;
  const { FieldValue } = await import('firebase-admin/firestore');

  // Pre-filter so the slice length is a safe upper bound on ops-per-batch, then
  // chunk the writes past the Firestore 500-op batch cap (a mass-failure run can
  // exceed it; a single commit() would throw and enqueue nothing for retry).
  const toEnqueue = failedItems.filter((item) => item.recipient?.email
    && item.ambiguousDelivery !== true
    && !item.meta?.discoveryMode
    && !item.meta?.discoveryClaim
    && !item.meta?.isOperatorVerification
    && item.meta?.deliveryAttemptId
    && Array.isArray(item.meta?.rankingJobs)
    && item.meta.rankingJobs.length > 0
    && item.meta.rankingJobs.every((job) => Boolean(jobDedupKey(job))));
  const enqueued = toEnqueue.length;

  if (enqueued > 0) {
    await commitInChunks(db, toEnqueue, (batch, item) => {
      const docRef = db.collection(RETRY_COLLECTION).doc();
      batch.set(docRef, {
        alertId: item.meta?.alertId || '',
        email: item.recipient.email,
        deliveryState: 'definite-failure',
        sourceAttemptId: item.meta?.deliveryAttemptId || null,
        subject: item.payload?.subject || '',
        html: item.payload?.html || '',
        rankingDeliveryId: item.meta?.rankingDeliveryId || null,
        rankingVariant: item.meta?.rankingVariant || null,
        rankingAffinityProfile: typeof item.meta?.rankingAffinityProfile === 'boolean'
          ? item.meta.rankingAffinityProfile
          : null,
        rankingJobs: item.meta?.rankingJobs || [],
        subjectExperiment: item.meta?.subjectExperiment || JOB_ALERT_SUBJECT_EXPERIMENT_ID,
        subjectExperimentActive: item.meta?.subjectExperimentActive === true,
        subjectExperimentPeriod: item.meta?.subjectExperimentPeriod || JOB_ALERT_SUBJECT_PERIOD_ID,
        subjectVariant: item.meta?.subjectVariant || 'control',
        subjectFreshnessQualified: item.meta?.subjectFreshnessQualified ?? null,
        createdAt: FieldValue.serverTimestamp(),
        retryCount: 0,
        error: (item.error || '').slice(0, 500),
      });
    });
    console.log(`   🔄 Enqueued ${enqueued} failed emails for retry (max ${MAX_RETRY_COUNT} retries)`);
  }
}

async function quarantineUnclassifiedRetryItem(db, doc, data, FieldValue) {
  const email = String(data.email || '').trim().toLowerCase();
  const alertId = String(data.alertId || '').trim();
  const quarantineReason = String(data.quarantineReason || 'legacy-retry-outcome-not-proven-definite');
  const jobs = Array.isArray(data.rankingJobs) ? data.rankingJobs : [];
  const alertRef = email.includes('@') && alertId && !alertId.includes('/')
    ? db.collection('job_alert_subscribers').doc(email).collection('alerts').doc(alertId)
    : null;
  await db.runTransaction(async (tx) => {
    const [retrySnap, alertSnap] = await Promise.all([
      tx.get(doc.ref),
      alertRef ? tx.get(alertRef) : Promise.resolve(null),
    ]);
    if (!retrySnap.exists || retrySnap.data()?.deliveryState === 'definite-failure') return;
    if (alertRef && alertSnap?.exists && jobs.length > 0) {
      const current = alertSnap.data() || {};
      const ledger = normalizeDeliveryLedger(current.deliveryLedger);
      const sentMap = normalizeSentMap(current.sentJobIds);
      const now = Date.now();
      const jobsNeedingBlock = jobs.filter((job) => {
        const key = jobDedupKey(job);
        if (!key || deliveryEntryBlocksRetry(ledger[key], now)) return false;
        const sentAt = sentMap[key];
        return !(Number.isFinite(sentAt) && now - sentAt < DEDUP_WINDOW_MS);
      });
      if (jobsNeedingBlock.length > 0) {
        tx.update(alertRef, {
          deliveryLedger: mergeDeliveryLedger(
            ledger,
            jobsNeedingBlock,
            now,
            DELIVERY_STATES.AMBIGUOUS,
            {
              claimId: `legacy-retry:${doc.id}`,
              provider: 'legacy-unknown',
              reason: quarantineReason,
            },
          ),
          deliveryLastOutcome: DELIVERY_STATES.AMBIGUOUS,
          deliveryLastOutcomeAt: now,
          deliveryLastOutcomeReason: quarantineReason,
        });
      }
    }
    tx.update(doc.ref, {
      deliveryState: 'quarantined',
      quarantineReason,
      quarantinedAt: FieldValue.serverTimestamp(),
    });
  });
}

// ── Retry queue: process pending retries ────────────────────

// Righe in quarantena piu' vecchie di 30 giorni: il loro unico scopo e' la
// diagnosi, e il ledger dell'alert tiene gia' il marcatore che blocca il reinvio.
// La query e' sul solo `quarantinedAt` (indice a campo singolo), a blocchi, cosi'
// non serve un indice composito e ogni run ne ripulisce al piu' un blocco.
export const RETRY_QUARANTINE_RETENTION_DAYS = 30;
const RETRY_QUARANTINE_PURGE_LIMIT = 400;

export async function purgeStaleQuarantinedRetryRows(db, { nowMs = Date.now() } = {}) {
  try {
    const cutoff = new Date(nowMs - RETRY_QUARANTINE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const stale = await db.collection(RETRY_COLLECTION)
      .where('quarantinedAt', '<', cutoff)
      .limit(RETRY_QUARANTINE_PURGE_LIMIT)
      .get();
    const rows = stale.docs.filter((doc) => doc.data()?.deliveryState === 'quarantined');
    if (rows.length === 0) return 0;
    await commitInChunks(db, rows, (batch, doc) => batch.delete(doc.ref));
    console.log(`   🧹 Retry queue: ${rows.length} quarantined row(s) older than ${RETRY_QUARANTINE_RETENTION_DAYS} days removed`);
    return rows.length;
  } catch (error) {
    // Pulizia opportunistica: un fallimento non deve fermare i retry.
    console.warn(`   ⚠️  Retry-queue purge skipped: ${redactEmailAddresses(error?.message || error)}`);
    return 0;
  }
}

async function processRetryQueue(db) {
  if (ALLOWED_EMAILS) {
    console.log('   🔄 Retry queue: skipped in targeted operator verification; queue and production state are untouched');
    return { succeeded: 0, sent: 0, ambiguous: 0, requeued: 0, recipients: new Set() };
  }
  // La coda si legge per intero, come prima: una riga SENZA `deliveryState` (storica)
  // non e' selezionabile con una query (Firestore non filtra i campi assenti, ne' con
  // `==`, ne' con `!=`/`not-in`), e va classificata e messa in quarantena col
  // marcatore che blocca il reinvio, mai ignorata. Il costo che cresceva era quello
  // delle righe in quarantena, che non venivano mai cancellate: il passo seguente le
  // ripulisce dopo 30 giorni (perf-plan PR 6), quindi la lettura resta limitata.
  await purgeStaleQuarantinedRetryRows(db);
  const snap = await db.collection(RETRY_COLLECTION).get();
  if (snap.empty) {
    console.log('   🔄 Retry queue: empty — nothing to retry');
    return { succeeded: 0, sent: 0, ambiguous: 0, requeued: 0, recipients: new Set() };
  }

  console.log(`   🔄 Retry queue: ${snap.size} item(s) read`);
  const { sendEmailCascade, BULK_PROVIDER_MIN_INTERVAL_MS } = await import('./lib/email-cascade.mjs');
  const { FieldValue } = await import('firebase-admin/firestore');

  const retryEmails = [];
  const retryDocs = [];
  const retryCandidates = [];
  const maxRetryCountByDeliveryKey = new Map();

  for (const doc of snap.docs) {
    const data = doc.data();
    const email = String(data.email || '').trim().toLowerCase();
    const alertId = String(data.alertId || '').trim();
    const jobs = Array.isArray(data.rankingJobs) ? data.rankingJobs : [];
    if (data.deliveryState !== 'definite-failure'
      || !email.includes('@')
      || !alertId
      || alertId.includes('/')
      || jobs.length === 0
      || jobs.some((job) => !jobDedupKey(job))) continue;
    const key = jobAlertDeliveryKey({ to: email, alertId, meta: { rankingJobs: jobs } });
    const retryCount = Number.isFinite(Number(data.retryCount)) ? Math.max(0, Number(data.retryCount)) : 0;
    maxRetryCountByDeliveryKey.set(key, Math.max(maxRetryCountByDeliveryKey.get(key) || 0, retryCount));
  }

  for (const doc of snap.docs) {
    const data = doc.data();
    const email = String(data.email || '').trim().toLowerCase();
    // A TARGET_EMAIL run is an operator verification. Leave every other
    // recipient's retry item untouched — including malformed/maxed-out items —
    // so a QA send cannot delete, deliver, or advance another user's state.
    if (ALLOWED_EMAILS && !ALLOWED_EMAILS.has(email)) continue;
    if (data.deliveryState !== 'definite-failure') {
      if (data.deliveryState !== 'quarantined') {
        await quarantineUnclassifiedRetryItem(db, doc, data, FieldValue);
        console.warn(`   ⚠️  Quarantined legacy job-alert retry item ${doc.id}; provider outcome is not proven definite`);
      }
      continue;
    }
    const alertId = String(data.alertId || '').trim();
    if (!email.includes('@') || !alertId || alertId.includes('/')) {
      // Preserve malformed rows for diagnosis; without a stable recipient and
      // alert identity the retry worker cannot prove that sending is safe.
      await doc.ref.set({
        deliveryState: 'quarantined',
        quarantineReason: 'malformed-retry-identity',
        quarantinedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      console.warn(`   ⚠️  Quarantined malformed job-alert retry item ${doc.id}`);
      continue;
    }

    const retryCountKey = jobAlertDeliveryKey({
      to: email,
      alertId,
      meta: { rankingJobs: data.rankingJobs },
    });
    const retryCount = maxRetryCountByDeliveryKey.get(retryCountKey)
      ?? (Number.isFinite(Number(data.retryCount)) ? Math.max(0, Number(data.retryCount)) : 0);
    if (retryCount >= MAX_RETRY_COUNT) {
      // Only rows explicitly marked as a definite failure reach this limit.
      console.warn(`   ⚠️  Giving up on retry for alert ${data.alertId} after ${retryCount} retries`);
      await doc.ref.delete();
      continue;
    }

    retryCandidates.push({ doc, data, email, alertId });
  }

  // A retry stores rendered HTML, so it cannot rely on the eligibility checks
  // that ran when the first attempt was built. Re-read the live alert and both
  // subscriber documents before every retry: an opt-out, a deleted/paused
  // alert or a provider suppression must
  // stop the queued message too. Lookup failures leave the queue item intact
  // and send nothing; fail-open here would turn a transient read error into a
  // post-unsubscribe delivery.
  const RETRY_LOOKUP_CHUNK_SIZE = 200;
  let retrySuppressed = 0;
  let retryStale = 0;
  for (let i = 0; i < retryCandidates.length; i += RETRY_LOOKUP_CHUNK_SIZE) {
    const chunk = retryCandidates.slice(i, i + RETRY_LOOKUP_CHUNK_SIZE);
    try {
      const refs = chunk.flatMap(({ email, alertId }) => [
        db.collection('job_alert_subscribers').doc(email).collection('alerts').doc(alertId),
        db.collection('newsletter_subscribers').doc(email),
        db.collection('job_alert_subscribers').doc(email),
      ]);
      const snaps = await db.getAll(...refs);
      for (let j = 0; j < chunk.length; j += 1) {
        const item = chunk[j];
        const [alertSnap, newsletterSnap, jobAlertRootSnap] = snaps.slice(j * 3, j * 3 + 3);
        const alert = alertSnap.exists ? alertSnap.data() || {} : null;
        const newsletter = newsletterSnap.exists ? newsletterSnap.data() || {} : null;
        const jobAlertRoot = jobAlertRootSnap.exists ? jobAlertRootSnap.data() || {} : null;

        let discardReason = null;
        let consentProof = null;
        if (!alert || alert.active !== true || alert.paused === true) {
          discardReason = 'alert-not-live';
          retryStale += 1;
        } else if (isCrossChannelStop(newsletter) || isJobAlertExcluded(jobAlertRoot?.status)) {
          discardReason = 'suppressed';
          retrySuppressed += 1;
        } else {
          const consent = evaluateJobAlertConsent({ alert, subscriber: newsletter });
          if (!consent.allowed) {
            discardReason = 'no-subscription-basis';
            retrySuppressed += 1;
          } else {
            consentProof = {
              allowed: true,
              basis: consent.reason || 'unspecified',
              checkedAt: new Date().toISOString(),
            };
          }
        }

        if (discardReason) {
          await item.doc.ref.delete();
          console.log(`   🧹 Dropped queued job-alert retry (${discardReason}) for alert ${item.alertId}`);
          continue;
        }

        const rankingJobs = Array.isArray(item.data.rankingJobs) ? item.data.rankingJobs : [];
        const stableJobKeys = rankingJobs.map(jobDedupKey);
        const deliveryLedger = normalizeDeliveryLedger(alert.deliveryLedger);
        if (hasLiveProviderAttemptIntent(deliveryLedger, rankingJobs)) {
          console.log(`   ⏳ Retry left pending for alert ${item.alertId}; another run owns an active provider attempt`);
          continue;
        }
        const stillUnsentJobs = filterUnsentJobs(
          rankingJobs,
          normalizeSentMap(alert.sentJobIds),
          Date.now(),
          DEDUP_WINDOW_MS,
          deliveryLedger,
          true,
        );
        if (rankingJobs.length === 0
          || stableJobKeys.some((key) => !key)
          || stillUnsentJobs.length !== rankingJobs.length) {
          await item.doc.ref.set({
            deliveryState: 'quarantined',
            quarantineReason: 'retry-jobs-no-longer-proven-unsent',
            quarantinedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
          console.warn(`   ⚠️  Quarantined job-alert retry for alert ${item.alertId}; job delivery ledger blocks a safe resend`);
          continue;
        }

        // Per-user send-time (#3798): deliberately NO scheduledAt here. A retry
        // means the first attempt already missed today's daily quota window —
        // the recipient is already late, so send it the moment fresh quota is
        // available rather than deferring it further to their preferred hour.
        retryEmails.push({
          payload: {
            from: FROM_EMAIL,
            to: [item.email],
            subject: item.data.subject,
            html: item.data.html,
            tags: [
              { name: 'type', value: 'job-alert-retry' },
              { name: 'alert_id', value: item.alertId },
              { name: 'subject_experiment', value: item.data.subjectExperiment || JOB_ALERT_SUBJECT_EXPERIMENT_ID },
              { name: 'subject_variant', value: item.data.subjectVariant || 'control' },
            ],
          },
          recipient: { email: item.email },
          deliveryRef: alertSnap.ref,
          meta: {
            type: 'job-alert-retry',
            // Lo snapshot appena letto e' la precondizione dell'intent anche per la coda.
            alertSnapshot: alertSnap.updateTime
              ? { data: { deliveryLedger: alert.deliveryLedger, sentJobIds: alert.sentJobIds }, updateTime: alertSnap.updateTime }
              : null,
            alertId: item.alertId,
            deliveryAttemptId: createJobAlertDeliveryAttemptId(item.alertId, 'job-alert-retry'),
            rankingDeliveryId: item.data.rankingDeliveryId || null,
            rankingVariant: item.data.rankingVariant || 'control',
            // null for a retry queued before the field existed.
            rankingAffinityProfile: typeof item.data.rankingAffinityProfile === 'boolean'
              ? item.data.rankingAffinityProfile
              : null,
            rankingJobs,
            subject: item.data.subject || null,
            subjectExperiment: item.data.subjectExperiment || JOB_ALERT_SUBJECT_EXPERIMENT_ID,
            subjectExperimentActive: item.data.subjectExperimentActive === true,
            subjectExperimentPeriod: item.data.subjectExperimentPeriod || JOB_ALERT_SUBJECT_PERIOD_ID,
            subjectVariant: item.data.subjectVariant || 'control',
            subjectFreshnessQualified: item.data.subjectFreshnessQualified ?? null,
            consentProof,
            isOperatorVerification: !!ALLOWED_EMAILS,
          },
        });
        retryDocs.push({
          ref: item.doc.ref,
          data: item.data,
          alertRef: db.collection('job_alert_subscribers').doc(item.email)
            .collection('alerts').doc(item.alertId),
        });
      }
    } catch (err) {
      console.warn(`   ⚠️  Retry consent lookup failed for ${chunk.length} queued email(s): ${redactEmailAddresses(err?.message || err)}`);
      // No candidate in this chunk is added to retryEmails, so the queue keeps
      // them for a later run after the transient read failure clears.
    }
  }

  if (retryEmails.length === 0) {
    console.log(`   🔄 Retry queue: no sendable entries (stale ${retryStale}, suppressed ${retrySuppressed})`);
    return { succeeded: 0, sent: 0, ambiguous: 0, requeued: 0, recipients: new Set() };
  }

  console.log(`   🔄 Retrying ${retryEmails.length} email(s)...`);
  // Pass the same onSent so retried emails also write a maileroo_message_meta
  // record — otherwise their open/click webhooks fall back to `skipped` (the exact
  // attribution bug fixed for the first-send path in #1135).
  let result;
  const blockedBeforeProviderKeys = new Set();
  const consentDeniedBeforeProviderKeys = new Set();
  const consentUnknownBeforeProviderKeys = new Set();
  try {
    result = await sendEmailCascade(retryEmails, {
      ...JOB_ALERT_SEND_THROTTLE,
      mailerooRefChannel: JOB_ALERT_MAILEROO_REF_CHANNEL,
      providerMinIntervalMs: BULK_PROVIDER_MIN_INTERVAL_MS,
      onSent: onSentComposed,
      onAmbiguous: onAmbiguousComposed,
      beforeProviderAttempt: async (item, provider) => {
        const decision = await beforeJobAlertProviderAttempt(item, provider);
        const deliveryKey = jobAlertDeliveryKey(item);
        if (decision !== true) {
          if (decision?.reason === 'delivery-ledger-blocked') blockedBeforeProviderKeys.add(deliveryKey);
          if (decision?.reason === 'consent-denied') consentDeniedBeforeProviderKeys.add(deliveryKey);
          if (decision?.reason === 'consent-unknown') consentUnknownBeforeProviderKeys.add(deliveryKey);
        }
        return decision;
      },
      quiet: true,
    });
  } catch (error) {
    await finalizeDefiniteFailuresFromCascadeError(error);
    try {
      await finalizeIntentsBeforeConsentStops(error?.partialResult?.skipped);
    } catch (cleanupError) {
      console.warn('⚠️ Could not release a retry delivery intent after a consent stop:', redactEmailAddresses(cleanupError?.message || cleanupError));
    }
    throw error;
  }
  await finalizeIntentsBeforeConsentStops(result.skipped);
  for (const item of result.skipped || []) {
    if (item.skipReason === 'consent-unknown') consentUnknownBeforeProviderKeys.add(jobAlertDeliveryKey(item));
  }
  noteCascadeResult(result);

  const retryAcceptedKeys = new Set((result.accepted || [])
    .filter((item) => !item.persistFailed)
    .map(jobAlertDeliveryKey));
  const retryAmbiguousKeys = new Set([
    ...(result.ambiguous || []),
    ...(result.failed || []).filter((item) => item.ambiguousDelivery === true),
  ].map(jobAlertDeliveryKey));
  const retryDefiniteFailureItems = (result.failed || []).filter((item) => item.ambiguousDelivery !== true);
  for (const item of retryDefiniteFailureItems) {
    if (item.meta?.discoveryClaim || item.meta?.isOperatorVerification) continue;
    await finalizeJobAlertDeliveryAttempt(item, 'failed', item);
  }
  for (const item of (result.accepted || []).filter((candidate) => candidate.persistFailed)) {
    try {
      await finalizeJobAlertDeliveryAttempt(item, 'accepted', item);
      retryAcceptedKeys.add(jobAlertDeliveryKey(item));
    } catch (error) {
      retryAmbiguousKeys.add(jobAlertDeliveryKey(item));
      console.warn('⚠️ Accepted retry remains quarantined after writeback retry:', redactEmailAddresses(error?.message || error));
    }
  }
  const retryRepresentedKeys = new Set([
    ...(result.sent || []),
    ...(result.failed || []),
    ...(result.skipped || []),
  ].map(jobAlertDeliveryKey));

  const retryRankingRecords = (result.accepted || [])
    .filter((item) => item.meta?.rankingDeliveryId && item.meta?.rankingJobs?.length)
    .map((item) => ({
      deliveryId: item.meta.rankingDeliveryId,
      surface: 'job_alert',
      surfaceId: item.meta.alertId,
      alertId: item.meta.alertId,
      email: item.recipient?.email,
      variant: item.meta.rankingVariant || 'control',
      affinityProfile: item.meta.rankingAffinityProfile,
      jobs: item.meta.rankingJobs,
      sentAt: new Date(),
    }));
  if (retryRankingRecords.length > 0) {
    try {
      await recordJobEmailImpressions(db, retryRankingRecords, { mode: JOB_EMAIL_RANKING_IMPRESSIONS_MODE });
    } catch (error) {
      console.warn('⚠️ Retry ranking impression persist failed:', redactEmailAddresses(error?.message || error));
    }
    for (const record of retryRankingRecords) {
      try {
        const alertRef = db.collection('job_alert_subscribers').doc(String(record.email).toLowerCase())
          .collection('alerts').doc(String(record.alertId));
        const update = {};
        for (const [index, job] of record.jobs.entries()) {
          Object.assign(update, buildEmbeddedRankingUpdate({
            jobId: stableJobId(job),
            position: job?.ranking?.position || index + 1,
            variant: record.variant,
            FieldValue,
          }));
        }
        if (Object.keys(update).length > 0) await alertRef.update(update);
      } catch (error) {
        console.warn(`⚠️ Retry embedded ranking persist failed for alert ${record.alertId}:`, redactEmailAddresses(error?.message || error));
      }
    }
  }

  // Match each provider outcome to the exact alert/job set. A recipient can
  // have several alerts, and the cascade can skip a queue row when another run
  // already owns its delivery marker.
  const retryDefiniteFailureKeys = new Set(retryDefiniteFailureItems.map(jobAlertDeliveryKey));
  const retrySentAt = Date.now();
  const finalizedRetryDeliveryKeys = new Set();
  const finalizedRetryFailureKeys = new Set();

  let successCount = 0;
  let reEnqueueCount = 0;
  const retryRecipients = new Set((result.sent || [])
    .map((item) => String(item.recipient?.email || '').toLowerCase())
    .filter(Boolean));

  for (const retryDoc of retryDocs) {
    const { ref, data } = retryDoc;
    const email = String(data.email || '').trim().toLowerCase();
    const deliveryKey = jobAlertDeliveryKey({
      to: email,
      alertId: data.alertId,
      meta: { rankingJobs: data.rankingJobs },
    });
    // Defense in depth: retryDocs are filtered above, but the finalisation
    // guard keeps a targeted run from ever moving another recipient's cursor
    // or ledger if queue assembly changes later.
    if (ALLOWED_EMAILS && !ALLOWED_EMAILS.has(email)) continue;
    if (retryAcceptedKeys.has(deliveryKey)) {
      if (finalizedRetryDeliveryKeys.has(deliveryKey)) {
        try {
          await ref.delete();
          console.log(`   🧹 Removed duplicate retry row for alert ${data.alertId}`);
        } catch (error) {
          console.warn(`   ⚠️ Could not remove duplicate retry row ${ref.id}: ${redactEmailAddresses(error?.message || error)}`);
        }
        continue;
      }
      // Successfully retried — finalise the durable sent view before removing
      // the queue item. If this write fails, leave the item in the queue so the
      // accepted-but-unrecorded outcome remains visible for reconciliation.
      try {
        const jobs = Array.isArray(data.rankingJobs) ? data.rankingJobs : [];
        if (jobs.length > 0 && retryDoc.alertRef) {
          await db.runTransaction(async (tx) => {
            const alertSnap = await tx.get(retryDoc.alertRef);
            if (!alertSnap.exists) return;
            const current = alertSnap.data() || {};
            tx.update(retryDoc.alertRef, {
              lastMatchedAt: FieldValue.serverTimestamp(),
              matchCount: FieldValue.increment(jobs.length),
              sentJobIds: mergeSentJobs(
                normalizeSentMap(current.sentJobIds),
                jobs,
                retrySentAt,
                DEDUP_WINDOW_MS,
              ),
            });
          });
        }
        finalizedRetryDeliveryKeys.add(deliveryKey);
        successCount++;
        retryRecipients.add(email);
        await db.collection('job_alert_subscribers').doc(String(data.email).toLowerCase()).set({
          last_sent_at: FieldValue.serverTimestamp(),
        }, { merge: true });
        await ref.delete();
        console.log(`   ✅ Retry succeeded: alert ${data.alertId}`);
      } catch (error) {
        console.warn(`   ⚠️ Retry accepted but finalisation failed for alert ${data.alertId}; queue item retained: ${redactEmailAddresses(error?.message || error)}`);
      }
    } else if (retryAmbiguousKeys.has(deliveryKey)) {
      try {
        await ref.update({
          deliveryState: 'quarantined',
          quarantineReason: 'provider-outcome-ambiguous',
          quarantinedAt: FieldValue.serverTimestamp(),
        });
      } catch (error) {
        // Another worker may have resolved and removed this exact queue row.
        console.warn(`   ⚠️ Could not retain quarantined retry ${ref.id}: ${redactEmailAddresses(error?.message || error)}`);
      }
      console.warn(`   ⚠️ Retry quarantined for alert ${data.alertId} (provider-outcome-ambiguous); it will not be sent again automatically`);
    } else if (retryDefiniteFailureKeys.has(deliveryKey)) {
      if (finalizedRetryFailureKeys.has(deliveryKey)) {
        try {
          await ref.delete();
          console.log(`   🧹 Removed duplicate failed retry row for alert ${data.alertId}`);
        } catch (error) {
          console.warn(`   ⚠️ Could not remove duplicate failed retry row ${ref.id}: ${redactEmailAddresses(error?.message || error)}`);
        }
        continue;
      }
      // Still failed — increment retryCount
      const previousRetryCount = maxRetryCountByDeliveryKey.get(deliveryKey)
        ?? (Number.isFinite(Number(data.retryCount)) ? Math.max(0, Number(data.retryCount)) : 0);
      const newCount = previousRetryCount + 1;
      if (newCount >= MAX_RETRY_COUNT) {
        console.warn(`   ⚠️  Giving up on retry for alert ${data.alertId} after ${newCount} retries`);
        await ref.delete();
        finalizedRetryFailureKeys.add(deliveryKey);
      } else {
        await ref.update({
          retryCount: newCount,
          lastRetryAt: FieldValue.serverTimestamp(),
          lastError: (result.failed.find((failure) => jobAlertDeliveryKey(failure) === deliveryKey)?.error || 'unknown').slice(0, 500),
          deliveryState: 'definite-failure',
          quarantineReason: FieldValue.delete(),
          quarantinedAt: FieldValue.delete(),
        });
        finalizedRetryFailureKeys.add(deliveryKey);
        reEnqueueCount++;
        console.log(`   🔄 Retry failed for alert ${data.alertId} — attempt ${newCount}/${MAX_RETRY_COUNT}, will retry tomorrow`);
      }
    } else if (consentDeniedBeforeProviderKeys.has(deliveryKey)) {
      try {
        await ref.delete();
        console.log(`   🧹 Removed retry row for alert ${data.alertId}; current consent is denied`);
      } catch (error) {
        console.warn(`   ⚠️ Could not remove consent-denied retry ${ref.id}: ${redactEmailAddresses(error?.message || error)}`);
      }
    } else if (consentUnknownBeforeProviderKeys.has(deliveryKey)) {
      console.log(`   ⏳ Retry left pending for alert ${data.alertId}; current consent could not be verified`);
    } else if (blockedBeforeProviderKeys.has(deliveryKey)) {
      // Another live attempt owns the alert/job ledger. Leave this definite
      // failure row untouched so that owner can either accept it or release it
      // for a later retry.
      console.log(`   ⏳ Retry left pending for alert ${data.alertId}; provider attempt is owned by another run`);
    } else if (!retryRepresentedKeys.has(deliveryKey)) {
      try {
        await ref.update({
          deliveryState: 'quarantined',
          quarantineReason: 'delivery-ledger-blocked-before-provider',
          quarantinedAt: FieldValue.serverTimestamp(),
        });
      } catch (error) {
        // Another worker may have resolved and removed this exact queue row.
        console.warn(`   ⚠️ Could not retain quarantined retry ${ref.id}: ${redactEmailAddresses(error?.message || error)}`);
      }
      console.warn(`   ⚠️ Retry quarantined for alert ${data.alertId} (delivery-ledger-blocked-before-provider); it will not be sent again automatically`);
    } else {
      try {
        await ref.update({
          deliveryState: 'quarantined',
          quarantineReason: 'retry-outcome-not-classified',
          quarantinedAt: FieldValue.serverTimestamp(),
        });
      } catch (error) {
        console.warn(`   ⚠️ Could not retain unclassified retry ${ref.id}: ${redactEmailAddresses(error?.message || error)}`);
      }
      console.warn(`   ⚠️ Retry quarantined for alert ${data.alertId}; no safe terminal outcome was recorded`);
    }
  }

  const acceptedCount = (result.sent || []).length;
  const ambiguousCount = (result.ambiguous || []).length;
  console.log(`   🔄 Retry summary: ${acceptedCount} accepted (${successCount} confirmed), ${ambiguousCount} ambiguous, ${reEnqueueCount} will retry tomorrow`);
  return {
    succeeded: acceptedCount,
    sent: acceptedCount,
    confirmed: successCount,
    ambiguous: ambiguousCount,
    requeued: reEnqueueCount,
    recipients: retryRecipients,
  };
}

// ── Main ─────────────────────────────────────────────────────

/**
 * Everything the send loop decides about ONE alert before the network is
 * involved: profile, scoring, per-company cap, geo preference, and the
 * per-alert dedup against already-sent jobs. Pure and synchronous, so main()
 * can plan every alert while the live-link prefetcher checks the URLs of the
 * plans already made. Returns the ranked count (for the "all already sent"
 * log), the zero-match cause when nothing ranked, and the unsent `matched`
 * list the rest of the loop consumes. Exported for tests.
 */
function planAlertMatch(alert, {
  behaviorProfiles,
  lastClickedUrlByEmail,
  locationIndex,
  cityToCanton,
  subscriberProfiles,
  jobAlertProfiles = new Map(),
  applicationIntentAccountProfiles = new Map(),
  cvPersonalizationAccountProfiles = new Map(),
  recentJobs,
  now,
  featureCache = null,
  discoveryRanker = null,
  discoveryGeographies = new Map(),
  allowDiscovery = true,
  applicationIntentRankingEnabled = process.env.APPLICATION_INTENT_RANKING_ENABLED === 'true',
  compactMatches = false,
  // Indice dei candidati per l'intera run (perf-plan PR 2). Con l'indice le
  // righe da valutare arrivano da `candidateIndex.select()` — un sovrainsieme
  // provato di quelle con score > 0, nell'ordine dell'inventario — e `recentJobs`
  // non viene letto; `candidateCursorMs` è il limite inferiore della finestra.
  candidateIndex = null,
  candidateCursorMs = null,
  // Fast path del planning (JOB_ALERT_PLANNING_FASTPATH, default acceso): con
  // l'indice, risposte di ricerca e predicati per riga vanno allo scorer e il
  // ranking lavora su array tipizzati. A output identico; `false` = scorer e
  // ciclo a oggetti di prima. Senza `candidateIndex` non ha effetto.
  planningFastpath = true,
}) {
  // Enrich the alert with the subscriber's newsletter profile, browsing
  // personalization (filter usage + viewed-job geography) and the geography of
  // the job it was created from, then score every recent job against it.
  const behavior = behaviorProfiles.get(alert.email.toLowerCase()) || {};
  // The job the subscriber last clicked in an email — fold its geography into
  // the soft location boost (strongest intent; #3025).
  const clicked = clickedJobMeta(lastClickedUrlByEmail.get(alert.email.toLowerCase()), locationIndex);
  const sourceJobLocations = sourceJobLocationsFor(alert, locationIndex);
  const accountProfile = applicationIntentAccountProfiles.get(alert.email.toLowerCase());
  const applicationIntent = accountProfile
    && accountProfile.uid === behavior.applicationIntentAuthUid
    && accountProfile.optedOut !== true
    ? behavior.applicationIntent
    : null;
  const cvProfile = cvPersonalizationAccountProfiles.get(alert.email.toLowerCase());
  const cvSkills = cvProfile && cvProfile.uid === behavior.applicationIntentAuthUid
    ? cvProfile.skills
    : [];
  const extras = {
    behaviorLocations: [...(behavior.behaviorLocations || []), ...clicked.locations],
    behaviorTokens: behavior.behaviorTokens || [],
    sourceJobLocations,
    // High-confidence geo signals for the graduated geo preference (#2993):
    // explicit on-site filters + clicked/source job geography. Passive
    // viewed-job cities are deliberately excluded (see buildAlertProfile).
    strongLocations: [
      ...(behavior.filterLocations || []),
      ...clicked.locations,
      ...sourceJobLocations,
    ],
    cityToCanton,
    applicationIntent,
    cvSkills,
    now,
  };
  const profile = buildAlertProfile(
    alert,
    mergeAlertSubscriberSignals(
      subscriberProfiles.get(alert.email.toLowerCase()) || null,
      jobAlertProfiles.get(alert.email.toLowerCase()) || null,
    ),
    extras,
  );
  const channelSubscriber = jobAlertProfiles.get(alert.email.toLowerCase()) || {};
  const subscriber = subscriberProfiles.get(alert.email.toLowerCase()) || {};
  const discoveryMode = Boolean(discoveryRanker && allowDiscovery
    && classifyZeroMatchCause(profile) === 'empty-profile'
    && discoveryCanAttempt(channelSubscriber, now));
  const discoveryCandidates = discoveryMode ? [] : null;
  // Canary gate: broadcast-restricted ads only ever match the OWNER's alerts,
  // so a test listing can't reach real alert subscribers.
  const ownerAlert = isOwnerEmail(alert.email);
  // needsRetranslation only means translations FROM the job's source locale
  // are stale — exclude a job from THIS alert only when its own source
  // locale differs from the recipient's locale (#4715).
  const alertLocale = nlNormLocale(alert.locale);
  // Relevance score + graduated freshness boost: a job first seen within
  // 24h/48h gets +2/+1 on top of its relevance so GENUINELY new listings win
  // near-ties against the re-crawled backlog (the pool re-admits the whole
  // inventory daily — see MATCH_WINDOW_MS). The boost never resurrects a
  // 0-score job: relevance still decides IF a job surfaces, freshness only
  // decides how high.
  //
  // One pass over the candidate window, with the alert's scorer compiled once
  // (#9314): since #9471 the window is the recipient's whole catch-up
  // inventory (~19K rows per alert in production, 96M rows in run
  // 36097910375), so the two eligibility filters, the per-row entry objects of
  // the zero-score rows and the per-row profile work were paid ~19K times per
  // alert. The eligibility rules, the scorer's answer and the row order are
  // unchanged; `candidateCount` still counts every eligible row.
  //
  // The tiebreak timestamp is parsed ONCE per surviving entry, not twice per
  // comparison (#9314): the comparator's two `new Date()` calls per compare
  // were ~40% of the matching CPU. The value is the exact expression the
  // comparator used (NaN included), so every pairwise result — and therefore
  // the order — is unchanged.
  // Con l'indice le righe arrivano già escluse (canary, needsRetranslation,
  // finestra) e `candidateCount` è il popcount dell'insieme eleggibile nella
  // finestra, quindi identico al conteggio del ciclo legacy senza visitarlo.
  const fastpathRequested = Boolean(candidateIndex && planningFastpath && !discoveryMode);
  const selection = candidateIndex
    ? candidateIndex.select(profile, {
      locale: alertLocale,
      ownerAlert,
      cursorMs: candidateCursorMs,
      // Discovery: l'elenco completo delle righe eleggibili, come oggi.
      forceWindow: discoveryMode,
      fastpath: fastpathRequested,
    })
    : null;
  // Il fast path richiede una selezione completa (colonne e indici di riga
  // allineati alle righe): una selezione che non li porta ricade sul ciclo a oggetti.
  const fastSelection = fastpathRequested && selection && selection.columns
    && selection.rowIndices && selection.rowIndices.length === selection.rows.length
    ? selection
    : null;
  const scoreJob = createAlertScorer(profile, alertLocale, featureCache, {
    applicationIntentRankingEnabled,
    ...(fastSelection ? {
      searchAnswers: fastSelection.searchAnswers,
      predicates: fastSelection.predicates,
    } : {}),
  });
  const applicationIntentJobKeys = applicationIntentRankingEnabled
    ? profile.applicationIntentJobKeys || new Set()
    : new Set();
  const scored = [];
  const compactMetadataByJob = compactMatches ? new WeakMap() : null;
  let candidateCount = 0;
  let scoredRows = 0;
  let fastRanking = null;
  if (fastSelection) {
    fastRanking = rankSelectionFast({
      selection: fastSelection,
      scoreJob,
      profile,
      now,
      applicationIntentRankingEnabled,
      applicationIntentJobKeys,
    });
    scoredRows = fastRanking.scoredRows;
  } else for (const job of (selection ? selection.rows : recentJobs)) {
    if (!selection) {
      if (!ownerAlert && isCanaryJob(job)) continue;
      if (job.needsRetranslation === true && alertLocale !== (job.sourceLang || 'it')) continue;
      candidateCount++;
    }
    if (discoveryMode) { discoveryCandidates.push(job); continue; }
    scoredRows++;
    const relevance = scoreJob(job);
    if (relevance <= 0) continue;
    const applicationIntentRanked = applicationIntentRankingEnabled
      && applicationIntentJobKeys.has(buildApplicationIntentJobKey(job));
    const firstSeenMs = jobFirstSeenMs(job);
    const existingRelevanceSignals = applicationIntentRanked && Array.isArray(job.relevanceSignals)
      ? job.relevanceSignals
        .filter((signal) => typeof signal === 'string' && signal.length <= 64)
        .slice(0, 15)
      : [];
    const metadata = {
      relevanceScore: relevance,
      ...(applicationIntentRanked ? {
        applicationIntentBoost: ALERT_APPLICATION_INTENT_BOOST,
        relevanceSignals: [...new Set([...existingRelevanceSignals, 'application_intent'])],
      } : {}),
      // Carry the parsed immutable discovery date to the final ranking
      // layer; crawledAt is intentionally not a freshness clock.
      newnessAt: Number.isFinite(firstSeenMs) && firstSeenMs > 0 ? firstSeenMs : null,
    };
    if (compactMatches) {
      // The daily sender keeps full match pools across a bounded alert batch.
      // Keep only source references and the per-alert values needed by the
      // later shortlist ranking; materialize the full job only for the cards
      // that will actually be rendered.
      compactMetadataByJob.set(job, metadata);
      scored.push({
        job,
        score: relevance + freshnessBoost(job, now),
        // Keep the explicit source shape used by the sorting regression guard:
        // the value is still parsed once above and the comparator consumes it.
        firstSeenMs: job.firstSeenAt ? firstSeenMs : 0,
      });
    } else {
      scored.push({
        job: {
          ...job,
          ...metadata,
        },
        score: relevance + freshnessBoost(job, now),
        // Keep the explicit source shape used by the sorting regression guard:
        // the value is still parsed once above and the comparator consumes it.
        firstSeenMs: job.firstSeenAt ? firstSeenMs : 0,
      });
    }
  }
  if (selection) candidateCount = selection.candidateCount;
  const sorted = fastRanking ? null : scored
    .sort((a, b) => {
      // Primary: higher score first.
      const scoreDiff = b.score - a.score;
      if (scoreDiff !== 0) return scoreDiff;
      // Tiebreak: more recently first-seen jobs first. Without this, location-only
      // alerts (where every match has score=2) yielded an arbitrary insertion order
      // and stale jobs leaked into the subject line.
      const recencyDiff = b.firstSeenMs - a.firstSeenMs;
      if (recencyDiff !== 0) return recencyDiff;
      return applicationIntentRankingEnabled
        ? compareApplicationIntentJobKeys(a.job, b.job)
        : 0;
    });

  // Per-company cap: at most 2 jobs per company in the surfaced list. Without
  // this, recency-sorted location-only alerts produce 9/10 cards from the same
  // employer (e.g. all EOC) — visually monotone. Overflow jobs are only moved
  // to the tail here; the hard cap (MAX_JOBS_PER_EMPLOYER) that drops them from
  // the email is applied by rankEmailJobs on the final order.
  const rankedAll = fastRanking ? null : diversifyJobEmployers(sorted.map((entry) => entry.job));

  // Graduated geo preference (#2993): for a keyword-only alert with no explicit
  // location/canton scope, prefer jobs in the subscriber's area (resolved from
  // their home city + explicit on-site filters + clicked/source job) so a
  // Ticino nurse stops receiving Basel/Zürich roles — while still falling back
  // to out-of-area matches when too few local ones exist (never starves a
  // sparse alert). No-op when the alert already scopes geography itself.
  const ipGeo = discoveryGeographies.get(alert.email.toLowerCase());
  const personalizationOptOut = subscriber[RANKING_PERSONALIZATION_OPT_OUT_FIELD] === true;
  const registrationGeo = personalizationOptOut ? {} : subscriber.geo_country ? subscriber : channelSubscriber.geo_country ? channelSubscriber
    : { geo_country: ipGeo?.country, geo_region: ipGeo?.region, geo_city: ipGeo?.city };
  const signupSlug = extractSlugFromSourcePage(subscriber.source_page || channelSubscriber.source_page || '');
  const signupJobGeo = personalizationOptOut ? [] : locationIndex.get(String(signupSlug).toLowerCase())?.geo || [];
  // Fast path: `ranked` are row POSITIONS in `selection.rows` (see
  // job-alert-planning-fastpath.mjs); the geo split already ran on them.
  const ranked = fastRanking
    ? fastRanking.ranked
    : discoveryMode
      ? discoveryRanker(discoveryCandidates, discoveryGeography(registrationGeo, profile, signupJobGeo), now)
      : partitionByGeoPreference(rankedAll, profile);

  if (ranked.length === 0) {
    return {
      alert,
      candidateCount,
      scoredRows,
      rankedCount: 0,
      zeroCause: classifyZeroMatchCause(profile, { eligibleCandidateCount: candidateCount }),
      sentMap: null,
      matched: [],
      ...(selection ? { indexStrategy: selection.strategy } : {}),
      ...(fastRanking ? { planningFastpath: true } : {}),
    };
  }

  // De-dup: drop jobs already emailed to THIS alert within the dedup window.
  // Without this a re-crawled job (its crawledAt refreshes, so it re-enters the
  // 24h pool) headlines the alert every single day — the "I keep getting the
  // same jobs" report (#2993). When nothing new remains we skip the send
  // entirely rather than re-mail stale offers.
  const sentMap = normalizeSentMap(alert.sentJobIds);
  let matched;
  if (fastRanking) {
    const isUnsent = createUnsentJobPredicate(
      sentMap,
      now,
      DEDUP_WINDOW_MS,
      normalizeDeliveryLedger(alert.deliveryLedger),
    );
    matched = [];
    // The ranking metadata exists only for the jobs that reach `matched`:
    // `rankEmailJobs` reads it from the jobs it is given and from no other.
    for (const position of ranked) {
      const job = fastRanking.rowOf(position);
      if (!isUnsent(job)) continue;
      const metadata = fastRanking.metadataOf(position);
      if (compactMatches) {
        compactMetadataByJob.set(job, metadata);
        matched.push(job);
      } else {
        matched.push({ ...job, ...metadata });
      }
    }
  } else {
    matched = filterUnsentJobs(
      ranked,
      sentMap,
      now,
      DEDUP_WINDOW_MS,
      normalizeDeliveryLedger(alert.deliveryLedger),
    );
  }
  const result = { alert, candidateCount, scoredRows, rankedCount: ranked.length, zeroCause: null, sentMap, matched,
    ...(profile.preferredTowns.length > 0
      ? { townPreference: { towns: profile.preferredTowns, cantons: profile.cantons } }
      : {}),
    ...(discoveryMode ? { discoveryMode: true } : {}),
    ...(selection ? { indexStrategy: selection.strategy } : {}),
    ...(fastRanking ? { planningFastpath: true } : {}) };
  if (compactMatches) {
    result.rankingMetadata = compactMetadataByJob;
  }
  return result;
}

/**
 * Pianifica UN alert scegliendo fra il percorso legacy (finestra intera allo
 * scorer) e l'indice dei candidati, secondo il rollout (perf-plan PR 2):
 *
 *  - `off`: solo legacy (kill switch);
 *  - `shadow`: decide il legacy; su un campione deterministico (hash dell'id
 *    dell'alert) l'indice è ricalcolato e confrontato;
 *  - `on`: decide l'indice; sul campione si ricalcola il legacy e, se i due piani
 *    divergono (candidateCount, rankedCount, zeroCause, matched: id, ordine,
 *    score), si usa il piano LEGACY per quell'alert e si conta `indexMismatch`.
 *    Un'eccezione dell'indice vale come divergenza: il run non si ferma.
 *
 * Il campione si decide sull'hash del PERCORSO del documento (`alertSampleKey`), non
 * sul solo id: gli alert del backfill hanno tutti lo stesso id. Nei log compaiono
 * l'id e un identificatore non personale (12 esadecimali di sha256), mai l'email.
 * Esportata per i test.
 *
 * @returns {{plan: object, windowRows: number, usedIndex: boolean, sampled: boolean}}
 */
export function planAlertForRun(alert, context, {
  cursor,
  selectLegacyWindow,
  candidateIndex = null,
  indexMode = 'off',
  sampleRate = 0,
  metrics = jobAlertMetrics,
  warn = console.warn,
} = {}) {
  let legacyWindowRows = null;
  let sampled = false;
  // Il piano legacy e' la VERIFICA indipendente dell'indice: non riceve mai
  // l'indice, quindi ne' vocabolario ne' risposte di ricerca ne' predicati ne'
  // colonne per riga (perf-plan V). Lo si toglie dal contesto anche se un
  // chiamante lo avesse messo li'.
  const {
    candidateIndex: _ignoredIndex,
    candidateCursorMs: _ignoredCursor,
    ...legacyContext
  } = context;
  const legacyPlan = () => {
    const jobs = selectLegacyWindow();
    legacyWindowRows = jobs.length;
    return planAlertMatch(alert, { ...legacyContext, recentJobs: jobs });
  };
  const indexedPlan = () => planAlertMatch(alert, {
    ...context,
    candidateIndex,
    candidateCursorMs: cursor.cursorMs,
  });
  const windowRowsOf = () => (candidateIndex ? candidateIndex.windowRowCount(cursor.cursorMs) : legacyWindowRows);
  const recordMismatch = (field) => {
    metrics.count('indexMismatch');
    warn(`   ⚠️  candidate-index mismatch on alert ${alert.id} [${alertDiagnosticId(alert)}] (${field}) — ${indexMode === 'on' ? 'using the legacy plan' : 'legacy decided'}`);
  };

  if (!candidateIndex || indexMode === 'off') {
    const plan = legacyPlan();
    return { plan, windowRows: legacyWindowRows, usedIndex: false, sampled };
  }

  sampled = isAlertSampledForIndexCheck(alertSampleKey(alert), sampleRate);
  if (indexMode === 'shadow') {
    const plan = legacyPlan();
    if (sampled) {
      metrics.count('indexSampled');
      try {
        const verdict = comparePlanOutcomes(plan, indexedPlan());
        if (!verdict.equal) recordMismatch(verdict.field);
      } catch (error) {
        metrics.count('indexErrors');
        recordMismatch(`error ${error?.name || 'Error'}`);
      }
    }
    return { plan, windowRows: legacyWindowRows, usedIndex: false, sampled };
  }

  // indexMode === 'on'
  let indexed;
  try {
    indexed = indexedPlan();
  } catch (error) {
    metrics.count('indexErrors');
    recordMismatch(`error ${error?.name || 'Error'}`);
    const plan = legacyPlan();
    return { plan, windowRows: legacyWindowRows, usedIndex: false, sampled };
  }
  if (sampled) {
    metrics.count('indexSampled');
    const plan = legacyPlan();
    const verdict = comparePlanOutcomes(plan, indexed);
    if (!verdict.equal) {
      recordMismatch(verdict.field);
      return { plan, windowRows: legacyWindowRows, usedIndex: false, sampled };
    }
  }
  metrics.count('indexedAlerts');
  if (indexed.indexStrategy) metrics.count(`strategy:${indexed.indexStrategy}`);
  if (indexed.planningFastpath) metrics.count('fastpathAlerts');
  return { plan: indexed, windowRows: windowRowsOf(), usedIndex: true, sampled };
}

/**
 * Telemetria dell'indice nella riga METRICS: tempo di costruzione dell'indice e,
 * per locale, il vocabolario della ricerca (parole, byte, ms). Senza questi dati un
 * dry-run non dice dove va il tempo residuo del planning.
 */
export function recordCandidateIndexTelemetry(candidateIndex, metrics = jobAlertMetrics) {
  if (!candidateIndex) return;
  const stats = candidateIndex.stats();
  metrics.set('indexBuildMs', stats.buildMs);
  metrics.set('indexBitsetBytes', stats.bitsetBytes);
  for (const [locale, vocabulary] of Object.entries(stats.searchVocabulary || {})) {
    metrics.set(`vocabularyBuildMs.${locale}`, vocabulary.buildMs);
    metrics.set(`vocabularyBytes.${locale}`, vocabulary.total);
    metrics.set(`vocabularyWords.${locale}`, vocabulary.words);
  }
}

/**
 * Matcher health on the ACTIVE inventory (owner decision 2026-10-04, issue
 * 9060): the synthetic alerts of scripts/lib/job-alert-matcher-health.mjs are
 * planned by the same `planAlertMatch` as the real alerts, but against every
 * open listing instead of a recipient's "new since my last email" window, and
 * with no subscriber/behaviour signal. Each probe is cut from a listing in that
 * inventory, so a zero is a matcher regression and never a quiet day.
 * `planMatch` is the seam the tests use to break the matcher on purpose.
 *
 * Never throws: main() calls this BEFORE sendBatch and the probes score rows of
 * the whole active inventory that no recipient window may contain this run, so
 * one malformed row must not abort the send for every subscriber. On an
 * exception the result carries `error` and zero probes, which the monitor
 * action treats as 'skip' (issue left untouched). `durationMs` is the measured
 * cost of the step, logged on the "Matcher health" line.
 */
function runJobAlertMatcherHealth(inventoryJobs, {
  now = Date.now(),
  locationIndex = new Map(),
  cityToCanton = new Map(),
  featureCache = null,
  maxProbes = MATCHER_HEALTH_MAX_PROBES,
  planMatch = planAlertMatch,
} = {}) {
  const startedAt = Date.now();
  try {
    const activeInventory = (inventoryJobs || []).filter((job) => isOpenJobAlertJob(job, now));
    const sample = buildMatcherHealthProbes(activeInventory, { maxProbes });
    const context = {
      behaviorProfiles: new Map(),
      lastClickedUrlByEmail: new Map(),
      locationIndex,
      cityToCanton,
      subscriberProfiles: new Map(),
      applicationIntentAccountProfiles: new Map(),
      recentJobs: activeInventory,
      now,
      featureCache,
    };
    const result = evaluateMatcherHealth(sample.probes, (alert) => planMatch(alert, context));
    return {
      ...result,
      error: null,
      durationMs: Date.now() - startedAt,
      activeInventoryCount: activeInventory.length,
      groupCount: sample.groupCount,
      sampledGroupCount: sample.sampledGroupCount,
      cantonCount: sample.cantonCount,
    };
  } catch (err) {
    return {
      probeCount: 0,
      passedCount: 0,
      failureCount: 0,
      failureByKind: {},
      failures: [],
      error: String(err?.message || err),
      durationMs: Date.now() - startedAt,
      activeInventoryCount: 0,
      groupCount: 0,
      sampledGroupCount: 0,
      cantonCount: 0,
    };
  }
}

async function main({ availability } = {}) {
  console.log('🔔 Job Alert Matching — Starting...');
  console.log(`   Mode: ${DRY_RUN ? 'DRY RUN' : 'LIVE'}`);
  console.log(`   Ranking impressions: ${JOB_EMAIL_RANKING_IMPRESSIONS_MODE} (requested=${process.env.JOB_EMAIL_RANKING_IMPRESSIONS_MODE || 'auto'}; ranking enabled=${JOB_EMAIL_RANKING_CONFIG.enabled}, rollout=${JOB_EMAIL_RANKING_CONFIG.rollout}, treatment=${JOB_EMAIL_RANKING_CONFIG.treatmentVariant})`);

  // FRO-353: Check feature flag from Firebase Remote Config
  // The flag is loaded by load-rc-env.mjs into process.env
  const featureEnabled = process.env.ENABLE_JOB_ALERTS === 'true';
  if (!featureEnabled) {
    console.log('   ⚠️  ENABLE_JOB_ALERTS is not true — skipping (feature flag off).');
    return;
  }

  // Telemetria per fase: il contatore si aggancia alle classi del client prima
  // della prima operazione, così nessuna lettura/scrittura sfugge (nemmeno
  // quelle delle librerie o del cascade). Mai bloccante.
  try {
    await installFirestoreOpCounterOnAdminSdk(jobAlertMetrics);
  } catch (error) {
    console.warn(`   ⚠️  Firestore op counter unavailable (metrics will lack read/write totals): ${redactEmailAddresses(error?.message || error)}`);
  }
  jobAlertMetrics.startMemorySampler();
  jobAlertMetrics.enter('retry');

  // 0. Process retry queue FIRST — retries get priority on fresh daily quota
  const db = await getFirestoreAdmin();
  // Esito della coda di retry: entra nel funnel come «retry di invii precedenti».
  let retryOutcome = { succeeded: 0, requeued: 0, recipients: new Set() };
  if (!DRY_RUN) {
    retryOutcome = await processRetryQueue(db);
  } else {
    console.log('   🔵 DRY RUN — skipping retry queue processing');
  }
  jobAlertMetrics.enter('load_alerts');

  // Per-user send-time (#3798): read the site-wide fallback hour written by
  // send-newsletter.mjs onto newsletter_subscribers/_meta_ once per run — a
  // single get(), not a per-recipient read. null when that doc doesn't exist
  // yet or the newsletter run never computed a global hour (too few qualified
  // users — see MIN_GLOBAL_SAMPLE_USERS in scripts/lib/send-schedule.mjs).
  let globalPreferredHour = null;
  try {
    const metaSnap = await db.collection('newsletter_subscribers').doc('_meta_').get();
    const hourUtc = metaSnap.exists ? metaSnap.data()?.global_preferred_send_hour_utc : null;
    globalPreferredHour = Number.isInteger(hourUtc) ? hourUtc : null;
  } catch (e) {
    console.warn(`   ⚠️  Global preferred send hour read failed: ${redactEmailAddresses(e?.message || e)}`);
  }

  // 1. Load the live inventory (+ full-dataset geo index for source-job
  // resolution). The recipient-specific cursor is applied only after the
  // alert documents are loaded, because each address can have a different
  // last successful send.
  const { inventory: inventoryJobs, recentCount, freshCount: genuinelyFreshJobs, locationIndex, cityToCanton } = loadJobs();
  console.log(`   Live inventory verified in the last 24h: ${recentCount}`);
  console.log(`   Genuinely fresh by firstSeenAt/postedDate (last 48h): ${genuinelyFreshJobs}`);
  // Diagnostic (#3020): confirm the full-dataset geo index is non-trivially
  // populated. Source-geo recovery for one-tap alerts (sourceJobLocationsFor)
  // is a soft no-op when this index is empty — so a size of 0 here means the
  // slug/slugByLocale/canton/location fields are absent from data/jobs.json and
  // the one-tap precision boost never materializes. Expected: ≫ 0.
  console.log(`   Geo index entries (slug/id → location): ${locationIndex.size}`);
  if (availability) availability.emailsAccepted = retryOutcome.succeeded;
  if (inventoryJobs.length === 0) {
    // Missing inventory is visible as an incomplete measurement.
    await printJobAlertFunnel({ retryOutcome });
    console.log('   No live inventory jobs — skipping.');
    return;
  }

  // 2. Load active alerts from Firestore.
  // Fast path: when TARGET_EMAIL is set, query that user's subcollection directly
  // (collection scope, no composite/single-field index required). This unblocks
  // workflow_dispatch test sends even if the collection-group index is missing.
  // Normal path: collectionGroup across job_alert_subscribers/*/alerts/* — needs
  // the composite index (active ASC, frequency ASC) declared in firestore.indexes.json.
  // Both paths project only the fields the sender reads (JOB_ALERT_SEND_FIELDS):
  // `ranking_stats` alone is most of a document and is never read here.
  let alertDocs;
  if (TARGET_EMAIL_RAW) {
    const subRef = db.collection('job_alert_subscribers').doc(TARGET_EMAIL_RAW).collection('alerts');
    const snap = await subRef.where('active', '==', true).select(...JOB_ALERT_SEND_FIELDS).get();
    alertDocs = snap.docs;
    console.log(`   📍 Direct subcollection query for the test recipient: ${alertDocs.length} active alert(s)`);
  } else {
    const alertsSnap = await db.collectionGroup('alerts').where('active', '==', true).select(...JOB_ALERT_SEND_FIELDS).get();
    alertDocs = alertsSnap.docs.filter((doc) => {
      // Defensive: collectionGroup returns ALL `alerts` subcollections in the project.
      // Restrict to docs whose grandparent collection is job_alert_subscribers.
      const grandparent = doc.ref.parent.parent?.parent?.id;
      return grandparent === 'job_alert_subscribers';
    });
  }
  // Contatori del funnel (scripts/lib/job-alert-funnel.mjs): ogni filtro registra
  // quanti alert scarta, così il riepilogo di fine run è la somma di questi numeri.
  const funnelIn = {
    archive: alertDocs.length, paused: 0, companyImmediate: 0, allowlist: 0, base: 0,
    profileDeferred: 0, suppressionDeferred: 0, suppressed: 0, backfill: 0, cooldown: 0, decayed: 0, notDue: 0,
    eligible: 0, noCandidate: 0, emptyProfile: 0, zeroMatch: 0, alreadySent: 0, deadLinks: 0,
    quotaDeferred: 0,
  };
  let alerts = alertDocs.map((doc) => {
    const data = doc.data();
    const parentEmail = doc.ref.parent.parent?.id || data.email;
    // `ref` is preserved so the post-send batch can update lastMatchedAt without
    // having to rebuild the path.
    const alert = { id: doc.id, ref: doc.ref, ...data, email: data.email || parentEmail };
    // L'updateTime dello snapshot (perf-plan PR 4b): e' la precondizione con cui
    // l'intent in WriteBatch prova che l'alert non e' cambiato dal caricamento.
    // Non enumerabile: non entra in nessuna copia o serializzazione dell'alert.
    Object.defineProperty(alert, '__loadedUpdateTime', { value: doc.updateTime ?? null, writable: true, enumerable: false });
    return alert;
  });
  // Include paused, immediate-company and not-due scopes: these are still
  // stated preferences, even when that alert is not being sent by this run.
  const discoveryBlockedRecipients = findDiscoveryBlockedRecipients(alerts);

  // Issue #4298 follow-up fix: `paused` is a dedicated flag, orthogonal to
  // `active` (which stays SOLELY the soft-delete flag — see
  // functions/src/newsletterSubscriptionManagement.js). A paused alert must
  // never send; skip it here before any downstream matching/logging.
  const beforePauseFilter = alerts.length;
  alerts = alerts.filter((a) => a.paused !== true);
  funnelIn.paused = beforePauseFilter - alerts.length;
  if (alerts.length !== beforePauseFilter) {
    console.log(`   ⏸️  Paused alerts skipped: ${beforePauseFilter - alerts.length}`);
  }

  // CompanyAlert on the IMMEDIATE cadence belongs to scripts/send-company-alerts.mjs
  // (#5012 phase 2), which is event-driven on new jobs. This is the negation of
  // that runner's claim predicate — one shared function
  // (scripts/lib/company-alert-routing.mjs), applied on both sides, so the two
  // senders stay disjoint AND total. Without it the subscriber would receive the
  // same job twice: once immediately, once in tomorrow's digest.
  const beforeImmediateFilter = alerts.length;
  alerts = alerts.filter((a) => !isImmediateCompanyAlert(a));
  funnelIn.companyImmediate = beforeImmediateFilter - alerts.length;
  if (alerts.length !== beforeImmediateFilter) {
    console.log(`   🏢 Immediate CompanyAlerts skipped (owned by send-company-alerts.mjs): ${beforeImmediateFilter - alerts.length}`);
  }

  // Filter to allowed emails during testing phase
  if (ALLOWED_EMAILS) {
    const before = alerts.length;
    alerts = alerts.filter((a) => ALLOWED_EMAILS.has(String(a.email || '').toLowerCase()));
    funnelIn.allowlist = before - alerts.length;
    if (before !== alerts.length) {
      console.log(`   ⚠️  Allowlist active: ${before} alerts → ${alerts.length} (admin-only testing)`);
    }
  }
  funnelIn.base = alerts.length;
  console.log(`   Active alerts: ${alerts.length}`);
  if (alerts.length === 0) {
    await printJobAlertFunnel({ funnelIn, retryOutcome });
    if (availability) availability.complete = true;
    console.log('   No active alerts — skipping.');
    return;
  }

  jobAlertMetrics.enter('profiles');
  jobAlertMetrics.set('alertsLoaded', funnelIn.archive);
  // 2b. Read newsletter sends from the last 36 hours for the cooldown gate.
  // SKIP_NEWSLETTER_COOLDOWN=1 bypasses this check (for manual test sends)
  const NEWSLETTER_COOLDOWN_MS = process.env.SKIP_NEWSLETTER_COOLDOWN === '1' ? 0 : 36 * 60 * 60 * 1000;
  const dailySkipsNewsletterCooldown = process.env.JOB_ALERT_DAILY_SKIPS_NEWSLETTER_COOLDOWN === 'on';
  const now = Date.now();
  const alertEmails = [...new Set(alerts.map((a) => a.email.toLowerCase()))];
  const newsletterCooldownSet = new Set();
  const autologinDisabledSet = new Set();
  // A failed batched Firestore read is a transient uncertainty about the
  // suppression state. Keep those addresses separate from suppression so the
  // alert is deferred and can be retried on the next run.
  const profileLookupFailedEmails = new Set();
  const suppressionLookupFailedEmails = new Set();
  // Everything that says "do not send this address a job alert", from either
  // channel's document:
  //   - the newsletter doc, via isCrossChannelStop(): address-level hard
  //     signals plus the explicit global stop-all. Newsletter unsubscribe
  //     remains channel-scoped and is handled by the newsletter sender.
  //   - the job-alert doc, via isJobAlertExcluded(): the same hard signals plus
  //     THIS channel's own inactivity sunset.
  const suppressedEmails = new Set();
  // Subscriber profiles keyed by lowercased email. Captured here (reusing the
  // newsletter_subscribers read this loop already performs — zero extra reads)
  // so the matcher can fold the newsletter profile (job_company, job_category,
  // sector_interest, location_interest, preferences, …) into relevance scoring.
  // Since perf-plan PR 6 only the recipients that can be sent today are read.
  const subscriberProfiles = new Map();
  // job_alert_subscribers/{email} raw doc data, keyed by lowercased email
  // (#3798 — this channel's OWN preferred_send_hour_utc/sample_count, read
  // for resolveEffectivePreferredHour; falls back to subscriberProfiles'
  // newsletter-channel data when this doc has no signal of its own yet).
  const jobAlertProfiles = new Map();
  // Browsing-personalization signals are loaded after cadence filtering, only
  // for recipients whose alerts can be sent in this run.
  const behaviorProfiles = new Map();
  // Application-intent ranking is allowed only when the private projection is
  // explicitly bound to the subscriber's Auth uid and the current users/{uid}
  // purpose preference permits it. Missing/erroring profile reads leave this
  // map empty, which is the intentional fail-closed behavior.
  const applicationIntentAccountProfiles = new Map();
  // CV skills are loaded automatically from the verified account's ready CV
  // projection; missing or inconsistent identity links leave this map empty.
  const cvPersonalizationAccountProfiles = new Map();
  // Raw personalization subdoc + whether the parent doc exists, kept so the
  // post-send enrichment step (section 6 below) can consolidate every signal
  // back into the flat profile fields (no-clobber).
  const personalizationRaw = new Map();
  const subscriberDocExists = new Set();
  // Last job-link the subscriber CLICKED in an email (ESP-recorded
  // `last_clicked_url`), keyed by email. The strongest intent signal we hold —
  // resolved to job geo/employer and fed at top weight into matching +
  // personalization (#3025). Prefer the alert-channel click over the newsletter.
  const lastClickedUrlByEmail = new Map();
  const LOOKUP_CHUNK_SIZE = 200; // emails per db.getAll() call

  // 2b-0. Profile reads, in the order of what each document DECIDES (perf-plan PR 6).
  //
  // Until PR 6 both parent documents (newsletter + job-alert) were read for
  // every recipient before any gate: ~14k recipients, ~28k reads, although only
  // ~3,8k alerts are scheduled on a given day. The two documents do not carry
  // the same decisions:
  //   - `job_alert_subscribers/{email}` carries the cadence stamps, the
  //     channel exclusion and the return-visit stamp: the due gate below is a
  //     pure function of (alert, this document, today). It is read for everyone.
  //   - `newsletter_subscribers/{email}` carries global suppression, consent,
  //     the cooldown and the profile signals of the matcher. None of them can
  //     matter for an alert that is not due today, so it is read only for the
  //     recipients with at least one alert due today, and for those with a
  //     decayed alert that could come back through a return visit.
  // The funnel changes accordingly: «soppressi», «senza base», «cooldown» now
  // count only the alerts scheduled today (see scripts/lib/job-alert-funnel.mjs).
  for (let i = 0; i < alertEmails.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = alertEmails.slice(i, i + LOOKUP_CHUNK_SIZE);
    try {
      // refs built INSIDE the try: `.doc(email)` throws synchronously on a
      // malformed id (e.g. an email containing `/`), and this loop has no
      // caller-level catch of its own — an escaped throw here propagates to
      // the top-level `main().catch()`, aborting the WHOLE script (every
      // remaining chunk + the downstream matching/send step), not just this
      // chunk's email(s).
      const refs = buildJobAlertProfileRefs(db, chunk, { only: 'job_alert' });
      const snaps = await db.getAll(...refs);
      chunk.forEach((email, idx) => {
        const alertSubDoc = snaps[idx];
        if (!alertSubDoc?.exists) return;
        const alertData = alertSubDoc.data() || {};
        jobAlertProfiles.set(email.toLowerCase(), { ...alertData });
        // Alert-channel click is the most relevant — it wins over the newsletter one.
        if (alertData.last_clicked_url) lastClickedUrlByEmail.set(email.toLowerCase(), alertData.last_clicked_url);
      });
    } catch (err) {
      // Fail closed: without the job-alert document the cadence gate cannot be
      // evaluated, so the alert stays queued for the next run.
      // Granularity is per-chunk: a getAll() failure is a single RPC-level error.
      chunk.forEach((email) => profileLookupFailedEmails.add(email.toLowerCase()));
      console.warn(`   ⚠️  batched job-alert profile lookup failed for ${chunk.length} subscriber(s): ${redactEmailAddresses(err?.message || err)}`);
    }
  }
  if (profileLookupFailedEmails.size > 0) {
    const before = alerts.length;
    alerts = alerts.filter((a) => !profileLookupFailedEmails.has(a.email.toLowerCase()));
    funnelIn.profileDeferred = before - alerts.length;
    console.warn(`   ⏳ Job-alert profile lookup failed; ${before - alerts.length} alert(s) deferred for the next run.`);
  }

  // 2c. Resolve each alert's effective cadence, then gate on it (#5705).
  //
  // WHAT CHANGED, AND WHY THE OLD GATE COULD NOT STAY. Until 2026-08-13 this
  // was three millisecond intervals — no gate at all on the `daily` tier, 36h
  // on `every-other-day`, 7 days on `weekly` — driven by the engagement tier
  // alone. Two things were wrong with it, both measured:
  //
  //   - Milliseconds against a cron whose dispatch delay is median 240 minutes
  //     and max 590 do not produce the interval they name: the "36h" gate
  //     behaved as 48h on a fast day and 72h on a slow one. The scale is now
  //     UTC CALENDAR DAYS (scripts/lib/cadenceCalendar.mjs), so the due set is
  //     a pure function of stored state and the day, and a rerun is a no-op.
  //
  //   - 1.025 alerts were on a cadence of one email a day, on a channel where
  //     6.306 of 6.835 active digest alerts were created by a backfill from the
  //     newsletter list rather than requested by anybody. The owner's decision
  //     of 2026-08-13 is a ceiling: JOB_ALERT_CADENCE_CEILING_DAYS = 7, which
  //     engagement may not lift, over the whole channel, with the alerts that
  //     carry `frequencyOverride: true` as the single exemption — those hold
  //     the person's own explicit choice about their own frequency.
  //
  // Reducing the frequency does NOT make these alerts consented; it makes them
  // less invasive. "Should they receive this at all?" stays open and is the
  // owner's (#5705).
  //
  // `effectiveTier` keeps carrying the ENGINE tier label (not the capped
  // interval) so the capacity-cut priority below still serves the most engaged
  // first and `last_engagement_tier` stays comparable with what previous runs
  // wrote.
  //
  // Since perf-plan PR 6 this gate runs BEFORE the newsletter document is read:
  // it only needs the alert and the job-alert document (see 2b-0).
  jobAlertMetrics.set('cadenceIndexViolations', 0);
  let decayedSkipped = 0;
  const ceilingHeld = { daily: 0, 'every-other-day': 0 };
  const reactivationCandidates = new Set();
  const reactivationProbeIso = new Date().toISOString();
  const refusedByReason = {};
  {
    const keep = [];
    for (const alert of alerts) {
      const emailKey = alert.email.toLowerCase();
      const decision = isJobAlertDueToday({
        alert,
        sub: jobAlertProfiles.get(emailKey) || null,
        todayIso: TODAY_ISO,
        nowMs: now,
      });
      alert.effectiveTier = decision.tier;
      alert.cadenceIntervalDays = decision.intervalDays;
      alert.cadenceManual = decision.manual;
      // SHADOW del limite inferiore del prossimo giorno eleggibile (perf-plan PR 8):
      // la query di caricamento NON cambia. Si misura soltanto quanti alert un
      // filtro su `cadence_next_eligible_on <= TODAY` avrebbe saltato, e soprattutto
      // quante volte avrebbe saltato un alert che la cadenza dice in programma
      // (`cadenceIndexViolations`, deve restare 0 per 7 giorni prima di usarlo).
      {
        const indexReading = cadenceIndexReading(alert, TODAY_ISO);
        jobAlertMetrics.count(indexReading.present ? 'cadenceIndexWithField' : 'cadenceIndexMissing');
        if (indexReading.skippable) {
          jobAlertMetrics.count('cadenceIndexSkippable');
          if (decision.due) jobAlertMetrics.count('cadenceIndexViolations');
        }
      }
      if (decision.decayed) {
        // A decayed alert can only come back through a return visit, and four of
        // the refusals of reactivationAfterReturnVisit need no newsletter
        // document: asking with `newsletter: null` cannot REFUSE what the
        // newsletter would allow (it only ever adds a refusal), so a refusal here
        // is final and a `reactivate` is a candidate to confirm after the read.
        const probe = reactivationAfterReturnVisit({
          alert,
          sub: jobAlertProfiles.get(emailKey) || null,
          newsletter: null,
          nowIso: reactivationProbeIso,
        });
        if (probe.reactivate) {
          reactivationCandidates.add(alert);
          keep.push(alert);
        } else {
          decayedSkipped++;
          if (probe.verdict !== JOB_ALERT_REACTIVATION_BLOCKS.NOT_DECAYED) {
            refusedByReason[probe.verdict] = (refusedByReason[probe.verdict] || 0) + 1;
          }
          logDetail(`   🪦 decaduto per cadenza — alert ${alert.id}`);
        }
        continue;
      }
      if (decision.ceilingApplied && ceilingHeld[decision.tier] != null) ceilingHeld[decision.tier]++;
      if (decision.due) keep.push(alert);
      else funnelIn.notDue += 1;
    }
    alerts = keep;
  }
  const scheduledToday = alerts.length;

  // 2b-1. The newsletter document, only for who can be sent today (perf-plan PR 6):
  // the recipients of the alerts due today and those of a decayed alert that a
  // return visit could bring back. It decides suppression, consent, cooldown and
  // feeds the profile signals of the matcher.
  const newsletterEmails = [...new Set(alerts.map((a) => a.email.toLowerCase()))];
  for (let i = 0; i < newsletterEmails.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = newsletterEmails.slice(i, i + LOOKUP_CHUNK_SIZE);
    try {
      const refs = buildJobAlertProfileRefs(db, chunk, { only: 'newsletter' });
      const snaps = await db.getAll(...refs);
      chunk.forEach((email, idx) => {
        const subDoc = snaps[idx];
        const emailKey = email.toLowerCase();
        if (subDoc?.exists) {
          subscriberDocExists.add(emailKey);
          const data = subDoc.data() || {};
          subscriberProfiles.set(emailKey, data);
          // The alert-channel click, when present, was recorded first and wins.
          if (data.last_clicked_url && !lastClickedUrlByEmail.has(emailKey)) lastClickedUrlByEmail.set(emailKey, data.last_clicked_url);
          // The whole row, not data.status: isCrossChannelStop owns the
          // address-level hard/global decision. Newsletter-only status/stamps
          // stay in the newsletter sender's channel-specific gate.
          if (isCrossChannelStop(data)) suppressedEmails.add(emailKey);
          const lastSentAt = data.last_sent_at;
          if (lastSentAt) {
            const ts = typeof lastSentAt.toMillis === 'function' ? lastSentAt.toMillis() : new Date(lastSentAt).getTime();
            if (now - ts < NEWSLETTER_COOLDOWN_MS) {
              newsletterCooldownSet.add(emailKey);
            }
          }
          if (data.autologin_enabled === false) {
            autologinDisabledSet.add(emailKey);
          }
        }
      });
    } catch (err) {
      // Fail closed: without the subscriber document we cannot evaluate the
      // suppression predicates safely. The alert stays queued for the
      // next run instead of becoming an accidental send.
      chunk.forEach((email) => suppressionLookupFailedEmails.add(email.toLowerCase()));
      console.warn(`   ⚠️  batched subscriber lookup failed for ${chunk.length} subscriber(s): ${redactEmailAddresses(err?.message || err)}`);
    }
  }
  for (const email of jobAlertProfiles.keys()) {
    // The channel's own exclusion (inactivity sunset, hard signals) comes from the
    // job-alert document that was read for everybody.
    if (isJobAlertExcluded(jobAlertProfiles.get(email)?.status)) suppressedEmails.add(email);
  }
  if (suppressionLookupFailedEmails.size > 0) {
    const before = alerts.length;
    alerts = alerts.filter((a) => !suppressionLookupFailedEmails.has(a.email.toLowerCase()));
    funnelIn.suppressionDeferred = before - alerts.length;
    const stillHere = new Set(alerts);
    for (const alert of [...reactivationCandidates]) if (!stillHere.has(alert)) reactivationCandidates.delete(alert);
    console.warn(`   ⏳ Subscriber suppression lookup failed; ${before - alerts.length} alert(s) deferred for the next run.`);
  }

  if (suppressedEmails.size > 0) {
    const before = alerts.length;
    alerts = alerts.filter((a) => {
      if (!suppressedEmails.has(a.email.toLowerCase())) return true;
      logDetail(`   🚫 soppresso — alert ${a.id} · stop globale, bounce, reclamo o lista provider`);
      reactivationCandidates.delete(a);
      return false;
    });
    funnelIn.suppressed = before - alerts.length;
    console.log(`   🚫 Suppressed (global stop / bounced / complained / provider list), among the alerts scheduled today: ${before - alerts.length} alert(s) skipped`);
  }
  // An alert backfilled from a newsletter document that carries no
  // relationship (profile-only: login fields, no status, no terms, no
  // consent) has no basis either — the same `hasSubscriptionBasis` floor the
  // newsletter senders apply since #9734, via the shared per-alert predicate.
  // Explicit alerts (alert form, company follow) keep their own basis.
  const alertConsentProofs = new Map();
  {
    const before = alerts.length;
    const consentCheckedAt = new Date().toISOString();
    alerts = alerts.filter((a) => {
      const consent = evaluateJobAlertConsent({
        alert: a,
        subscriber: subscriberProfiles.get(a.email.toLowerCase()) ?? null,
      });
      if (consent.allowed === true) {
        alertConsentProofs.set(`${a.email.toLowerCase()}\u0000${a.id}`, {
          allowed: true,
          basis: consent.reason || 'unspecified',
          checkedAt: consentCheckedAt,
        });
      }
      if (consent.allowed !== true) {
        logDetail(`   🚫 senza base di iscrizione — alert ${a.id} · ${consent.reason || 'nessun consenso verificabile'}`);
        reactivationCandidates.delete(a);
      }
      return consent.allowed === true;
    });
    funnelIn.backfill = before - alerts.length;
    if (before !== alerts.length) {
      console.log(`   🚫 Backfilled alerts without a subscription basis: ${before - alerts.length} alert(s) skipped`);
    }
  }
  if (autologinDisabledSet.size > 0) {
    console.log(`   🔒 Autologin opt-out: ${autologinDisabledSet.size} subscriber(s) will receive email without autologin token`);
  }
  let dailyCooldownBypasses = 0;
  if (newsletterCooldownSet.size > 0) {
    const before = alerts.length;
    alerts = alerts.filter((a) => {
      if (!newsletterCooldownSet.has(a.email.toLowerCase())) return true;
      if (dailySkipsNewsletterCooldown && a.cadenceIntervalDays === 1 && !reactivationCandidates.has(a)) {
        dailyCooldownBypasses++;
        return true;
      }
      logDetail(`   📬 rinviato (newsletter inviata da poco) — alert ${a.id}`);
      reactivationCandidates.delete(a);
      return false;
    });
    funnelIn.cooldown = before - alerts.length;
    console.log(`   📬 Newsletter cooldown (36h): ${before - alerts.length} alerts deferred (newsletter sent recently)`);
  }

  if (dailySkipsNewsletterCooldown) {
    console.log(`   📬 Newsletter cooldown (36h): ${dailyCooldownBypasses} daily alerts bypassed`);
  }

  // 2b-bis. Bring back the alerts whose owner came back to the site (#5705,
  // owner's decision of 2026-08-14).
  //
  // WHY HERE. The decision needs the newsletter document, the job-alert document
  // and the alert itself; all three are in memory by now. An alert reactivated on
  // this pass is due today like any other (it is re-evaluated below), which is the
  // behaviour "torna attivo da solo quando la persona torna sul sito" describes.
  // And it runs on the sender rather than in the browser because
  // `job_alert_subscribers/{email}` is `allow write: if true` in firestore.rules:
  // the stamp the site writes is a claim, and every one of the seven refusals is
  // re-checked here against state the browser cannot forge. The full argument is
  // in the docblock of reactivationAfterReturnVisit.
  //
  // Filter 5 of the owner's list — "an alert the person switched off never comes
  // back" — is also true by construction on this path: the query above only
  // loads `active == true`, so a switched-off alert is not even in `alerts`. The
  // predicate is still asked, because a guard that holds only because of how its
  // caller happens to query is the shape this repo keeps finding broken.
  //
  // Only the candidates of the cadence pass reach this point (perf-plan PR 6): a
  // decayed alert the job-alert document alone already refuses never needed the
  // newsletter read. The newsletter-dependent refusal (global stop) is applied
  // here with the real document.
  const pendingReactivations = [];
  {
    const reactivationNowIso = new Date().toISOString();
    const reactivations = pendingReactivations;
    const stillDecayed = [];
    for (const alert of reactivationCandidates) {
      const emailKey = alert.email.toLowerCase();
      const verdict = reactivationAfterReturnVisit({
        alert,
        sub: jobAlertProfiles.get(emailKey) || null,
        newsletter: subscriberProfiles.get(emailKey) || null,
        nowIso: reactivationNowIso,
      });
      if (verdict.reactivate) {
        // Il limite del prossimo giorno eleggibile torna a «oggi»: l'alert e' di nuovo
        // in gioco, e un limite terminale rimasto dal decadimento lo escluderebbe.
        verdict.alertFields[JOB_ALERT_NEXT_ELIGIBLE_FIELD] = TODAY_ISO;
        reactivations.push({ alert, emailKey, verdict });
        // Apply to the in-memory copies so the cadence gate below, and the
        // post-send state, both see the reactivated document rather than a
        // stale decayed one.
        Object.assign(alert, verdict.alertFields);
        const profile = jobAlertProfiles.get(emailKey);
        if (profile) Object.assign(profile, verdict.subFields);
      } else {
        refusedByReason[verdict.verdict] = (refusedByReason[verdict.verdict] || 0) + 1;
        stillDecayed.push(alert);
      }
    }
    if (reactivationCandidates.size > 0 || Object.keys(refusedByReason).length > 0) {
      console.log(`   🔁 Return-visit reactivations: ${reactivations.length}; refused: ${JSON.stringify(refusedByReason)}`);
    }
    // A candidate the newsletter document refused stays decayed; a reactivated one
    // goes through the same due gate as any other alert.
    const dropped = new Set(stillDecayed);
    decayedSkipped += stillDecayed.length;
    for (const alert of stillDecayed) logDetail(`   🪦 decaduto per cadenza — alert ${alert.id}`);
    const keep = [];
    for (const alert of alerts) {
      if (dropped.has(alert)) continue;
      if (reactivationCandidates.has(alert)) {
        const emailKey = alert.email.toLowerCase();
        const decision = isJobAlertDueToday({
          alert,
          sub: jobAlertProfiles.get(emailKey) || null,
          todayIso: TODAY_ISO,
          nowMs: now,
        });
        alert.effectiveTier = decision.tier;
        alert.cadenceIntervalDays = decision.intervalDays;
        alert.cadenceManual = decision.manual;
        if (decision.ceilingApplied && ceilingHeld[decision.tier] != null) ceilingHeld[decision.tier]++;
        if (!decision.due) { funnelIn.notDue += 1; continue; }
      }
      keep.push(alert);
    }
    alerts = keep;
  }
  funnelIn.decayed = decayedSkipped;
  if (decayedSkipped > 0) {
    console.log(`   🪦 Cadence-decayed alerts skipped: ${decayedSkipped} (terminal state; the alert stays active — see scripts/lib/jobAlertCadence.mjs)`);
  }
  console.log(`   📆 Scheduled today by cadence: ${scheduledToday} alert(s) (incl. return-visit candidates); not due today: ${funnelIn.notDue}`);
  // Con il tetto disattivato (null) la riga diceva «nulld»: si stampa solo se attivo.
  if (JOB_ALERT_CADENCE_CEILING_DAYS != null) console.log(`   ⏳ Cadence ceiling ${JOB_ALERT_CADENCE_CEILING_DAYS}d: ${ceilingHeld.daily} tier-1 and ${ceilingHeld['every-other-day']} tier-3 alerts held to the ceiling today`);

  // Personalization and first-discovery state affect ranking/idempotency, but
  // cannot change suppression, consent or today's cadence. Read them only for
  // the unique recipients that passed those gates; and the first-discovery
  // document only for those with an alert that could have an empty profile, the
  // only case the discovery path ever picks (perf-plan PR 6).
  jobAlertMetrics.enter('aux_profiles');
  const dueEmails = [...new Set(alerts.map((alert) => alert.email.toLowerCase()))];
  const discoveryEmails = new Set();
  for (const alert of alerts) {
    const emailKey = alert.email.toLowerCase();
    if (discoveryEmails.has(emailKey)) continue;
    if (mayHaveEmptyProfile(alert, subscriberProfiles.get(emailKey) || null, jobAlertProfiles.get(emailKey) || null)) {
      discoveryEmails.add(emailKey);
    }
  }
  jobAlertMetrics.set('firstDiscoveryReads', discoveryEmails.size);
  const failedAuxiliaryEmails = new Set();
  for (let i = 0; i < dueEmails.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = dueEmails.slice(i, i + LOOKUP_CHUNK_SIZE);
    try {
      const { refs, entries } = buildJobAlertAuxiliaryReadPlan(db, chunk, { discoveryEmails });
      const snapshots = await db.getAll(...refs);
      const byEmail = new Map(chunk.map((email) => [email, {}]));
      entries.forEach((entry, index) => { byEmail.get(entry.email)[entry.kind] = snapshots[index]; });
      chunk.forEach((email) => {
        const { personalization: personDoc, first_discovery: discoveryDoc } = byEmail.get(email);
        const profile = jobAlertProfiles.get(email) || {};
        const discoveryData = discoveryDoc?.exists ? discoveryDoc.data() || {} : {};
        profile.discovery_email = discoveryData.discovery || null;
        profile.discovery_ip_geo = discoveryData.ipGeo || null;
        jobAlertProfiles.set(email, profile);
        if (personDoc?.exists) {
          const personData = personDoc.data() || {};
          behaviorProfiles.set(email, behaviorSignals(personData));
          personalizationRaw.set(email, personData);
        }
      });
    } catch (err) {
      chunk.forEach((email) => failedAuxiliaryEmails.add(email));
      console.warn(`   ⚠️  auxiliary profile lookup failed for ${chunk.length} due recipient(s): ${redactEmailAddresses(err?.message || err)}`);
    }
  }
  if (failedAuxiliaryEmails.size > 0) {
    const before = alerts.length;
    alerts = alerts.filter((alert) => !failedAuxiliaryEmails.has(alert.email.toLowerCase()));
    funnelIn.suppressionDeferred += before - alerts.length;
  }

  // Keep reactivation writes behind all reads required for the same send.
  // An auxiliary lookup failure therefore preserves the old defer/no-write behavior.
  const reactivationsToPersist = pendingReactivations.filter((item) => !failedAuxiliaryEmails.has(item.emailKey));
  if (reactivationsToPersist.length > 0 && !DRY_RUN) {
    // L'alert riattivato NON puo' usare la precondizione `lastUpdateTime` dello
    // snapshot di t0: fra il caricamento e questa scrittura un altro processo puo'
    // aver scritto un intent o `sentJobIds`, e il ledger in memoria sarebbe piu'
    // vecchio di una precondizione presa sul writeTime di questa riattivazione (un
    // AMBIGUOUS altrui verrebbe sovrascritto e l'email partirebbe due volte). Dopo
    // la scrittura `__loadedUpdateTime` e' quindi azzerato: il primo intent di
    // questo alert ripiega sulla transazione per email, che rilegge il documento.
    const reactivationItems = reactivationsToPersist.filter((item) => item.alert.ref);
    for (let offset = 0; offset < reactivationItems.length; offset += 400) {
      const chunk = reactivationItems.slice(offset, offset + 400);
      const batch = db.batch();
      for (const item of chunk) batch.update(item.alert.ref, item.verdict.alertFields);
      await batch.commit();
      chunk.forEach((item) => { item.alert.__loadedUpdateTime = null; });
    }
    const subFieldsByEmail = new Map();
    for (const item of reactivationsToPersist) subFieldsByEmail.set(item.emailKey, item.verdict.subFields);
    await commitInChunks(db, [...subFieldsByEmail], (batch, [emailKey, fields]) => {
      batch.set(db.collection('job_alert_subscribers').doc(emailKey), fields, { merge: true });
    });
    console.log(`   🔁 ${reactivationsToPersist.length} decayed alert(s) reactivated — cadence_decayed_at kept as the record of what we did`);
  }

  const verifiedAccountUids = new Map();
  try {
    const uidByEmail = verifiedAccountUids;
    for (const [email, behavior] of behaviorProfiles) {
      const newsletter = subscriberProfiles.get(email) || {};
      const alertSubscriber = jobAlertProfiles.get(email) || {};
      const linkedUids = [
        newsletter.user_id,
        newsletter.userId,
        newsletter.uid,
        alertSubscriber.user_id,
        alertSubscriber.userId,
        alertSubscriber.uid,
      ].filter((candidate) => typeof candidate === 'string' && candidate.trim())
        .map((candidate) => candidate.trim());
      const authUid = typeof behavior.applicationIntentAuthUid === 'string'
        ? behavior.applicationIntentAuthUid.trim()
        : '';
      // Subscriber aliases can survive auth migrations. Require every stored
      // alias to agree with the current verified UID before reading its CV.
      if (authUid && linkedUids.length > 0 && linkedUids.every((uid) => uid === authUid)) {
        uidByEmail.set(email, authUid);
      }
    }
    const uids = [...new Set(uidByEmail.values())];
    if (uids.length > 0) {
      if (typeof db.getAll !== 'function') throw new Error('batched users profile lookup unavailable');
      const accountProfiles = new Map();
      const PROFILE_CHUNK_SIZE = 200;
      for (let i = 0; i < uids.length; i += PROFILE_CHUNK_SIZE) {
        const chunk = uids.slice(i, i + PROFILE_CHUNK_SIZE);
        const snapshots = await db.getAll(...chunk.map((uid) => db.collection('users').doc(uid)));
        snapshots.forEach((snapshot, index) => {
          const exists = typeof snapshot?.exists === 'function' ? snapshot.exists() : snapshot?.exists === true;
          if (!exists) return;
          const data = snapshot.data() || {};
          accountProfiles.set(chunk[index], { optedOut: data.applicationIntent?.optedOut === true });
        });
      }
      for (const [email, uid] of uidByEmail) {
        const account = accountProfiles.get(uid);
        if (account && !account.optedOut) applicationIntentAccountProfiles.set(email, { uid, optedOut: false });
      }
    }
  } catch (err) {
    applicationIntentAccountProfiles.clear();
    console.warn(`   ⚠️  Application-intent account preference lookup failed; ranking signal disabled: ${redactEmailAddresses(err?.message || err)}`);
  }

  // CV-derived ranking is an additional signal for the verified account's
  // ready parser profile. A failed projection read disables only this signal;
  // it never changes an alert's hard criteria or geo scope.
  try {
    const uids = [...new Set(verifiedAccountUids.values())];
    if (uids.length > 0) {
      if (typeof db.getAll !== 'function') throw new Error('batched CV profile lookup unavailable');
      const PROFILE_CHUNK_SIZE = 200;
      const readyProfiles = new Map();
      for (let i = 0; i < uids.length; i += PROFILE_CHUNK_SIZE) {
        const chunk = uids.slice(i, i + PROFILE_CHUNK_SIZE);
        const requestedUids = new Set(chunk);
        const snapshots = await db.getAll(...chunk.map((uid) => db.collection('user_cv_profiles').doc(uid)));
        snapshots.forEach((snapshot) => {
          // Associate by snapshot document ID rather than getAll return order;
          // an unexpected or missing ID cannot attach another account's skills.
          const profileUid = typeof snapshot?.id === 'string' ? snapshot.id : '';
          if (!requestedUids.has(profileUid)) return;
          const exists = typeof snapshot?.exists === 'function' ? snapshot.exists() : snapshot?.exists === true;
          if (!exists) return;
          const data = snapshot.data() || {};
          if (data.userId !== profileUid || data.status !== 'ready') return;
          const profile = data.profile && typeof data.profile === 'object' ? data.profile : {};
          const skills = [...(Array.isArray(profile.skills) ? profile.skills : []), ...(Array.isArray(profile.languages) ? profile.languages : [])]
            .filter((skill) => typeof skill === 'string')
            .map((skill) => skill.trim())
            .filter(Boolean)
            .slice(0, 40);
          if (skills.length > 0) readyProfiles.set(profileUid, skills);
        });
      }
      for (const [email, uid] of verifiedAccountUids) {
        const skills = readyProfiles.get(uid);
        if (skills) cvPersonalizationAccountProfiles.set(email, { uid, skills });
      }
    }
  } catch (err) {
    cvPersonalizationAccountProfiles.clear();
    console.warn(`   ⚠️  CV job-alert personalization lookup failed; CV ranking signal disabled: ${redactEmailAddresses(err?.message || err)}`);
  }

  // 2d. Resolve the real provider budget before matching, but do not slice the
  // candidate list here. Matching can eliminate zero-match, already-sent and
  // dead-link alerts; spending a slot on those only after the match is known
  // lets the sender reach the next eligible recipient. The loop below scans
  // the complete engagement-ordered list and stops only when this budget is
  // actually consumed. Its bounded batches are the memory boundary.
  funnelIn.eligible = alerts.length;
  const { getAvailableCascadeQuota } = await import('./lib/email-cascade.mjs');
  const availableQuota = await getAvailableCascadeQuota();
  alerts.sort((a, b) => (ENGAGEMENT_SEND_PRIORITY[a.effectiveTier] ?? 2) - (ENGAGEMENT_SEND_PRIORITY[b.effectiveTier] ?? 2));
  const { quotaBuffer, quotaCapacity, capacity: sendBudget } = resolveJobAlertCapacity({
    alertCount: alerts.length,
    availableQuota,
  });
  if (alerts.length > sendBudget) {
    console.log(`   📉 Capacity check: ${availableQuota} cascade quota left today (buffer ${quotaBuffer}, usable ${quotaCapacity}); considering all ${alerts.length} eligible alerts in engagement order; matching until the send budget of ${sendBudget} emails remains after zero-match/dedup/live-link filtering`);
  } else {
    console.log(`   📉 Capacity check: ${availableQuota} cascade quota left today (buffer ${quotaBuffer}, usable ${quotaCapacity}); matching all ${alerts.length} eligible alerts; send budget ${sendBudget} emails`);
  }

  // 3. Match alerts to jobs
  const evaluatedRecipients = availability ? new Set() : null;
  const recipientsWithNewJobs = availability ? new Set() : null;
  let totalMatches = 0;
  // Shared across every alert/locale below so the same job's page is never
  // HEAD-checked twice in one run (#3172).
  const jobLiveCheckCache = new Map();

  // 3a. Plan every alert (CPU only), letting the live-link prefetcher check
  // the URLs of the plans already made in the background. The yield after each
  // alert is what lets the pool's I/O callbacks run between two plans. Job-side
  // scoring features are memoised within each bounded plan batch; retaining the
  // keyword bitmaps across the entire audience made the cache grow with every
  // distinct alert and defeated the batch memory boundary.
  // Row timestamps and expiry are recipient-independent: parsed once for the
  // run, not once per alert (#9314). Same windows as selectJobAlertCandidates.
  const selectCandidateWindow = createJobAlertCandidateSelector(inventoryJobs, { nowMs: now });
  // Indice dei candidati per l'intera run (perf-plan PR 2). `off` = solo legacy.
  const indexConfig = resolveCandidateIndexConfig(process.env, { dryRun: DRY_RUN });
  if (indexConfig.invalidMode) {
    console.warn('   ⚠️  JOB_ALERT_CANDIDATE_INDEX_MODE non riconosciuto: ripiego su `shadow` (decide il legacy, l\'indice è solo confrontato)');
  }
  for (const name of indexConfig.invalidSwitches) {
    console.warn(`   ⚠️  ${name} non riconosciuto (atteso on|off): ripiego su off, il percorso che non cambia nessun esito`);
  }
  const candidateIndex = indexConfig.mode === 'off' || quotaCapacity <= 0
    ? null
    : createJobAlertCandidateIndex(inventoryJobs, { nowMs: now, budgetBytes: indexConfig.budgetBytes });
  if (candidateIndex) {
    const indexStats = candidateIndex.stats();
    console.log(`   🗂️ Candidate index: mode=${indexConfig.mode}, ${indexStats.rows} open rows, verification sample ${(indexConfig.sampleRate * 100).toFixed(1)}%, bitset budget ${(indexConfig.budgetBytes / 1024 / 1024).toFixed(0)} MiB, planning fast path ${indexConfig.planningFastpath ? 'on' : 'off'}, vocabulary workers ${indexConfig.vocabularyWorkers ? 'on' : 'off'}`);
  }
  // Vocabolari di ricerca: costruiti subito, in parallelo ai caricamenti che
  // seguono (manifest delle pagine, profili di affinita'), invece che pigramente
  // al primo alert con una ricerca; l'attesa e' prima del primo piano.
  const vocabularyLocales = [...new Set(alerts.map((alert) => nlNormLocale(alert.locale)))];
  const vocabularyReady = candidateIndex && quotaCapacity > 0 && vocabularyLocales.length > 0
    ? candidateIndex.prepareSearchVocabularies({
      locales: vocabularyLocales,
      workers: indexConfig.vocabularyWorkers,
      log: (line) => console.warn(`   ⚠️  ${line}`),
    }).catch((error) => ({
      // Mai un rifiuto non atteso: i vocabolari si costruiranno pigramente, come prima.
      mode: 'none', locales: [], wallMs: 0, fallback: String(error?.message || error),
    }))
    : null;
  // Liveness: manifest delle pagine pubblicate (una richiesta) o controllo HTTP per
  // pagina, secondo disponibilita' e coerenza del manifest (perf-plan PR 5).
  jobAlertMetrics.enter('live_link');
  const liveLink = await createLiveLinkChecker({
    inventory: inventoryJobs,
    datasetAtMs: inventoryJobs.reduce((max, job) => Math.max(max, jobInventoryTimestampMs(job)), 0) || now,
  });
  jobAlertMetrics.enter('aux_profiles');
  const livenessPrefetcher = createJobLivenessPrefetcher(jobLiveCheckCache, { check: liveLink.check });
  // Affinity profiles are read only when the configured treatment is affinity.
  // The newness treatment is independent of personal profiles, so it avoids
  // this batch of Firestore reads. A failed read degrades to "no profile"
  // (standard order), never blocks.
  const affinityNow = new Date(now);
  const needsAffinityProfiles = rankingNeedsAffinityProfile({ config: JOB_EMAIL_RANKING_CONFIG });
  const { profiles: affinityProfiles, stats: affinityLoadStats } = needsAffinityProfiles
    ? await loadJobEmailAffinityProfiles(
      db,
      alerts.map((alert) => {
        const emailKey = alert.email.toLowerCase();
        return {
          email: emailKey,
          optOut: subscriberProfiles.get(emailKey)?.[RANKING_PERSONALIZATION_OPT_OUT_FIELD] === true,
        };
      }),
    )
    : {
      profiles: new Map(),
      stats: { recipients: 0, opted_out: 0, read: 0, found: 0, failed: 0, skipped_reason: 'not_required' },
    };
  const affinityContextByEmail = new Map();
  const affinityContextFor = (email) => {
    const emailKey = String(email || '').toLowerCase();
    if (!affinityContextByEmail.has(emailKey)) {
      affinityContextByEmail.set(emailKey, affinityRankingContext(affinityProfiles.get(emailKey) ?? null, affinityNow));
    }
    return affinityContextByEmail.get(emailKey);
  };
  // Keep only scalar diagnostics and recipient state across batches. The full
  // `matched` list, rendered HTML/text and provider result arrays stay inside
  // one callback so their copied job objects can be collected before the next
  // group of alerts is planned/sent.
  const zeroMatchAccumulator = createZeroMatchSummaryAccumulator();
  const popularity = readNewsletterDataset('data', 'job-popularity.json') || {};
  const discoveryRanker = createDiscoveryRanker(new Map(Object.entries(popularity)
    .map(([slug, views]) => [slug, Number(views) || 0])));
  const discoveryRecipientsPlanned = new Set();
  const discoveryGeographies = new Map();
  const lookupRegistrationGeo = createRegistrationGeoLookup();
  const geoLookupEmails = [...new Set(alerts.filter((alert) => {
    const email = alert.email.toLowerCase();
    const sub = subscriberProfiles.get(email) || {};
    const channel = jobAlertProfiles.get(email) || {};
    return !discoveryBlockedRecipients.has(email) && discoveryCanAttempt(channel, now)
      && sub[RANKING_PERSONALIZATION_OPT_OUT_FIELD] !== true
      && !sub.geo_country && !channel.geo_country
      && classifyZeroMatchCause(buildAlertProfile(alert, mergeAlertSubscriberSignals(sub, channel),
        { behaviorTokens: behaviorProfiles.get(email)?.behaviorTokens || [] })) === 'empty-profile';
  }).map((alert) => alert.email.toLowerCase()))];
  await runWithConcurrency(geoLookupEmails, 2, async (email) => {
    const channel = jobAlertProfiles.get(email) || {};
    const geo = await lookupRegistrationGeo(subscriberProfiles.get(email) || {}, channel.discovery_ip_geo);
    if (!geo) return;
    if (geo.country) discoveryGeographies.set(email, geo);
    // Niente transazione se il valore coincide con quello gia' salvato (PR 6).
    if (isSameIpGeo(geo, channel.discovery_ip_geo)) {
      jobAlertMetrics.count('ipGeoWritesSkipped');
    } else if (!DRY_RUN && !ALLOWED_EMAILS) {
      try {
        const owner = db.collection('job_alert_subscribers').doc(email);
        await db.runTransaction(async (tx) => {
          const current = await tx.get(owner);
          if (!current.exists || isAccountDeletedTombstone(current.data()) || isJobAlertExcluded(current.data()?.status)) return;
          tx.set(owner.collection('delivery_state').doc('first_discovery'),
            { ipGeo: geo }, { mergeFields: ['ipGeo'] });
        });
      } catch { /* Approximate geography is optional; popularity still works. */ }
    }
  });
  console.log(`   🧭 Registration-IP geography: ${discoveryGeographies.size}/${geoLookupEmails.length} approximate hints; missing lookups retain global popularity (no profile fields overwritten)`);
  const rankingVariantCounts = {};
  let rankingProfileCount = 0;
  const subjectCounts = {};
  let activeSubjectAssignments = 0;
  // sent = accettate dal provider (comprese le ambigue); ambiguous è il sottoinsieme
  // il cui esito non è confermato; recipients sono gli indirizzi unici raggiunti.
  const runStats = { planned: 0, sent: 0, failed: 0, ambiguous: 0, discoveryUnknown: 0, batches: 0, recipients: new Set(), discoveryPlanned: 0, discoveryDeferred: 0 };
  const scheduleOutcomes = new Map();
  const cadenceStateByEmail = new Map();
  const effectiveTierByEmail = new Map();
  const engineManagedSend = new Set();
  const cadenceSentAtIso = new Date().toISOString();
  let decayedNow = 0;
  const { FieldValue } = DRY_RUN
    ? { FieldValue: null }
    : await import('firebase-admin/firestore');

  const persistSentBatch = async (batchEmails, result) => {
    for (const item of result.persistFailedItems || []) {
      try {
        await finalizeJobAlertDeliveryAttempt(item, 'accepted', item);
      } catch (error) {
        console.warn('⚠️ Accepted job-alert delivery remains quarantined after writeback retry:', redactEmailAddresses(error?.message || error));
      }
    }
    const confirmedKeys = result.confirmedDeliveryKeys || new Set();
    const providerAcceptedKeys = result.sentDeliveryKeys || confirmedKeys;
    const providerAcceptedEmails = batchEmails.filter((email) => providerAcceptedKeys.has(jobAlertDeliveryKey(email)));
    const successfulEmails = batchEmails.filter((email) => confirmedKeys.has(jobAlertDeliveryKey(email)));
    // Keep provider-accepted keys for dedup, but count discovery acknowledgments
    // without a durable message ID as unknown/failed in the balanced funnel.
    runStats.sent += result.sent ?? providerAcceptedEmails.length;
    runStats.failed += result.failed ?? result.failedItems.length;
    runStats.ambiguous += result.ambiguous ?? 0;
    runStats.discoveryUnknown += result.discoveryUnknown ?? 0;
    for (const delivery of providerAcceptedEmails) runStats.recipients.add(delivery.to.toLowerCase());

    // Discovery claims protect only the recommendation slot. Also advance the
    // alert's per-job dedup map for every provider-accepted discovery delivery,
    // including accepted responses without a usable message ID. The ordinary
    // per-alert finalizer below owns this write for targeted sends.
    if (!ALLOWED_EMAILS) {
      const acceptedDiscoveryEmails = providerAcceptedEmails.filter((email) => email.discoveryClaim
        && email.ref
        && Array.isArray(email.sentJobs)
        && email.sentJobs.length > 0);
      for (const email of acceptedDiscoveryEmails) {
        await db.runTransaction(async (tx) => {
          const snapshot = await tx.get(email.ref);
          if (!snapshot.exists) return;
          const current = snapshot.data() || {};
          tx.update(email.ref, {
            sentJobIds: mergeSentJobs(
              normalizeSentMap(current.sentJobIds),
              email.sentJobs,
              Date.now(),
              DEDUP_WINDOW_MS,
            ),
          });
        });
      }
    }

    for (const delivery of successfulEmails) {
      const email = delivery.to.toLowerCase();
      const outcome = result.scheduleOutcomes?.get(email);
      if (outcome) scheduleOutcomes.set(email, outcome);
      if (ALLOWED_EMAILS) continue;

      const existingTier = effectiveTierByEmail.get(email);
      if (!existingTier || (ENGAGEMENT_SEND_PRIORITY[delivery.effectiveTier] ?? 2) < (ENGAGEMENT_SEND_PRIORITY[existingTier] ?? 2)) {
        effectiveTierByEmail.set(email, delivery.effectiveTier);
      }
      if (!delivery.cadenceManual) engineManagedSend.add(email);
      // Recompute when a later alert for the same recipient has a newer
      // provider outcome; the old all-at-once path used the last outcome too.
      if (!cadenceStateByEmail.has(email) || outcome) {
        const sub = jobAlertProfiles.get(email) || {};
        cadenceStateByEmail.set(email, nextJobAlertCadenceState({
          sub,
          engaged: engagedSinceLastJobAlertSend(sub),
          opened: openedSinceLastJobAlertSend(sub),
          sentAtIso: cadenceSentAtIso,
          provider: outcome?.provider ?? null,
          scheduledFor: scheduleOutcomes.get(email)?.scheduledFor ?? null,
        }));
      }
    }

    if (ALLOWED_EMAILS) return;

    const rankingRecords = successfulEmails
      .filter((email) => email.rankingDeliveryId && email.sentJobs?.length)
      .map((email) => ({
        deliveryId: email.rankingDeliveryId,
        surface: 'job_alert',
        surfaceId: email.alertId,
        alertId: email.alertId,
        email: email.to,
        variant: email.rankingVariant || 'control',
        affinityProfile: email.rankingAffinityProfile === true,
        jobs: email.sentJobs,
        sentAt: new Date(),
      }));
    if (rankingRecords.length > 0) {
      try {
        await recordJobEmailImpressions(db, rankingRecords, { mode: JOB_EMAIL_RANKING_IMPRESSIONS_MODE });
      } catch (error) {
        console.warn('⚠️ Job-alert ranking impression persist failed:', redactEmailAddresses(error?.message || error));
      }
    }

    // L'update dell'alert (lastMatchedAt, matchCount, cadence_scheduled_for,
    // ranking, decay) e' gia' dentro il finalize `accepted` (perf-plan PR 4a): una
    // scrittura per alert invece di due. Resta qui solo per un alert il cui
    // finalize non e' andato a buon fine, che altrimenti perderebbe il suo stato.
    const toUpdate = successfulEmails.filter((email) => email.ref
      && !fusedAlertUpdateKeys.has(jobAlertDeliveryKey(email)));
    await commitInChunks(db, toUpdate, (batch, email) => {
      const fields = typeof email.buildAcceptedAlertFields === 'function'
        ? email.buildAcceptedAlertFields({
          provider: scheduleOutcomes.get(email.to.toLowerCase())?.provider ?? null,
          scheduledFor: scheduleOutcomes.get(email.to.toLowerCase())?.scheduledFor ?? null,
        })
        : null;
      if (fields) batch.update(email.ref, fields);
    });

    const recipientsInBatch = [...new Set(successfulEmails.map((email) => email.to.toLowerCase()))];
    if (recipientsInBatch.length > 0) {
      await commitInChunks(db, recipientsInBatch, (batch, email) => {
        batch.set(db.collection('job_alert_subscribers').doc(email), {
          last_sent_at: FieldValue.serverTimestamp(),
          last_scheduled_for: scheduleOutcomes.get(email)?.scheduledFor ?? null,
          last_send_time_source: scheduleOutcomes.get(email)?.sendTimeSource ?? null,
          last_engagement_tier: effectiveTierByEmail.get(email) ?? null,
          ...(engineManagedSend.has(email) ? (cadenceStateByEmail.get(email) || {}) : {}),
        }, { merge: true });
      });
    }
  };

  // Matching keeps its working set to JOB_ALERT_PLAN_BATCH_SIZE. Keep rendered
  // payloads in a separate, smaller-lived queue so provider calls retain their
  // previous 64-recipient grouping without retaining full match pools.
  const pendingSendBatch = [];
  const flushPendingSendBatch = async (count = pendingSendBatch.length) => {
    const emails = pendingSendBatch.splice(0, count);
    if (emails.length === 0) return;
    jobAlertMetrics.enter('send');
    const result = await sendBatch(emails);
    runStats.batches += 1;
    console.log(formatJobAlertBatchLine(runStats.batches, result));
    if (result.failed > 0) await enqueueFailedEmails(db, result.failedItems);
    jobAlertMetrics.enter('persist');
    await persistSentBatch(emails, result);
    jobAlertMetrics.enter('planning');
  };

  const cursorReasons = {};
  let cursorCandidateCount = 0;
  let planningMs = 0;
  let prefetchDrainMs = 0;
  let quotaExhausted = quotaCapacity <= 0;
  let planBatchNumber = 0;
  let sampledPeakRssBytesAcrossPlan = null;
  let jobFeatureStore = createJobFeatureStore();
  if (vocabularyReady) {
    jobAlertMetrics.enter('planning');
    const vocabularyWaitStartedAt = performance.now();
    const vocabularyBuild = await vocabularyReady;
    jobAlertMetrics.set('vocabularyWaitMs', Math.round(performance.now() - vocabularyWaitStartedAt));
    jobAlertMetrics.set('vocabularyWallMs', vocabularyBuild.wallMs);
    console.log(`   📚 Search vocabulary: ${vocabularyBuild.mode}${vocabularyBuild.locales.length ? ` (${vocabularyBuild.locales.join(', ')}) in ${vocabularyBuild.wallMs} ms` : ''}${vocabularyBuild.fallback ? `, workers failed: ${vocabularyBuild.fallback}` : ''}`);
  }
  const planningBatchPhase = quotaCapacity > 0
    ? forEachJobAlertPlanBatch(alerts, async (alertBatch) => {
    jobAlertMetrics.enter('planning');
    planBatchNumber += 1;
    const batchPlans = [];
    // Immutable job features are reused across batches; keyword and search
    // bitmaps stay scoped to this batch so audience-dependent memory is bounded.
    const featureCache = createJobFeatureCache(jobFeatureStore);
    const memoryAtStart = process.memoryUsage();
    let sampledPeakHeapBytes = memoryAtStart.heapUsed;
    let sampledPeakRssBytes = memoryAtStart.rss;
    const sampleBatchMemory = () => {
      const usage = process.memoryUsage();
      sampledPeakHeapBytes = Math.max(sampledPeakHeapBytes, usage.heapUsed);
      sampledPeakRssBytes = Math.max(sampledPeakRssBytes, usage.rss);
    };
    const batchPlanningStartedAt = Date.now();
    for (const alert of alertBatch) {
      const recipientProfile = jobAlertProfiles.get(alert.email.toLowerCase()) || {};
      const windowOptions = {
        recipientLastSentAt: recipientProfile.last_sent_at,
        alertCreatedAt: alert.createdAt,
        initialLookbackMs: MATCH_WINDOW_MS,
      };
      // Stesso cursore di selectCandidateWindow (ne usa la stessa funzione): con
      // l'indice la finestra non si materializza, serve solo il limite.
      const cursor = resolveJobAlertCursor({ ...windowOptions, nowMs: now });
      cursorReasons[cursor.reason] = (cursorReasons[cursor.reason] || 0) + 1;
      const planStartedAt = performance.now();
      const vocabularyBefore = candidateIndex ? candidateIndex.searchVocabularyBuildMs() : 0;
      const { plan, windowRows, sampled: verifiedAgainstLegacy } = planAlertForRun(alert, {
        behaviorProfiles,
        lastClickedUrlByEmail,
        locationIndex,
        cityToCanton,
        subscriberProfiles,
        jobAlertProfiles,
        applicationIntentAccountProfiles,
        cvPersonalizationAccountProfiles,
        now,
        featureCache,
        discoveryRanker,
        discoveryGeographies,
        allowDiscovery: !discoveryRecipientsPlanned.has(alert.email.toLowerCase())
          && !discoveryBlockedRecipients.has(alert.email.toLowerCase()),
        compactMatches: true,
        planningFastpath: indexConfig.planningFastpath,
      }, {
        cursor,
        // `planAlertMatch` keeps its historical `recentJobs` name for the test
        // oracle, but the value is the recipient-aware candidate pool.
        selectLegacyWindow: () => selectCandidateWindow(windowOptions).jobs,
        candidateIndex,
        indexMode: indexConfig.mode,
        sampleRate: indexConfig.sampleRate,
      });
      // Tempo per strategia, al netto della costruzione una tantum del vocabolario
      // (riportata a parte per locale); gli alert verificati col legacy hanno una
      // chiave a se', cosi' il costo della verifica non si confonde con la strategia.
      {
        const vocabularyDelta = candidateIndex ? candidateIndex.searchVocabularyBuildMs() - vocabularyBefore : 0;
        const strategyKey = `${plan.indexStrategy || 'legacy'}${verifiedAgainstLegacy ? '+verify' : ''}`;
        jobAlertMetrics.count(`planMs.${strategyKey}`, Math.round(Math.max(0, performance.now() - planStartedAt - vocabularyDelta)));
        jobAlertMetrics.count(`planAlerts.${strategyKey}`);
      }
      cursorCandidateCount += windowRows;
      jobAlertMetrics.count('windowRows', windowRows);
      jobAlertMetrics.count('scoredRows', plan.scoredRows ?? 0);
      if (plan.discoveryMode && plan.matched.length > 0) discoveryRecipientsPlanned.add(alert.email.toLowerCase());
      const rankingVariant = plan.discoveryMode ? 'control' : assignJobRankingVariant({
        subjectId: alert.email,
        config: JOB_EMAIL_RANKING_CONFIG,
      });
      const subjectAssignment = plan.discoveryMode ? { variant: 'control', inExperiment: false } : assignJobAlertSubjectVariant({
        email: alert.email,
        alertId: alert.id,
        periodId: JOB_ALERT_SUBJECT_PERIOD_ID,
        config: JOB_ALERT_SUBJECT_CONFIG,
      });
      const { affinityProfile, affinityScorer } = affinityContextFor(alert.email);
      const rankingOptions = {
        variant: rankingVariant,
        affinityScorer,
        config: JOB_EMAIL_RANKING_CONFIG,
        rankingMetadata: plan.rankingMetadata,
        // «infermiere lugano»: prima la città; sotto il minimo si completa col cantone.
        ...(plan.townPreference
          ? { preferred: createTownMatcher(plan.townPreference.towns), preferredFloor: GEO_PREFERENCE_MIN_LOCAL }
          : {}),
        // Tetto per datore, tranne negli alert creati per una sola azienda.
        ...(isSingleEmployerAlert(alert) ? { maxPerEmployer: null } : {}),
      };
      // Prefetch only the current ranking shortlist. If a page is dead,
      // rankLiveJobsForEmail expands it one replacement at a time after the
      // shared pool has drained.
      const preflightRanked = plan.matched.length > 0
        ? rankEmailJobs(plan.matched, { ...rankingOptions, limit: MAX_JOB_CARDS })
        : [];
      batchPlans.push({
        ...plan,
        rankingVariant,
        rankingAffinityProfile: affinityProfile,
        rankingOptions,
        preflightRanked,
        subjectAssignment,
      });
      if (preflightRanked.length > 0) livenessPrefetcher.enqueue(preflightRanked, nlNormLocale(alert.locale));
      sampleBatchMemory();
      await new Promise((resolve) => setImmediate(resolve));
    }
    recordCandidateIndexTelemetry(candidateIndex);
    planningMs += Date.now() - batchPlanningStartedAt;

    const batchDrainStartedAt = Date.now();
    jobAlertMetrics.enter('live_link');
    await livenessPrefetcher.drain();
    jobAlertMetrics.enter('planning');
    prefetchDrainMs += Date.now() - batchDrainStartedAt;
    sampleBatchMemory();

    // Render this small plan group before creating the next one. Full match
    // lists are released at the group boundary; only rendered payloads can
    // accumulate in pendingSendBatch, independently bounded to provider size.
    const batchEmails = [];
    for (const {
      alert,
      candidateCount,
      rankedCount,
      zeroCause,
      sentMap,
      matched,
      discoveryMode,
      townPreference,
      rankingVariant,
      rankingAffinityProfile,
      rankingOptions,
      preflightRanked,
      subjectAssignment,
    } of batchPlans) {
      // A match is the unit that consumes provider quota, not an alert
      // candidate. Stop inside the bounded batch as soon as the real budget is
      // reached; the unvisited alert tail remains untouched for the next run.
      if (runStats.planned + batchEmails.length >= quotaCapacity) {
        quotaExhausted = true;
        break;
      }
      if (evaluatedRecipients) evaluatedRecipients.add(alert.email.trim().toLowerCase());
      addZeroMatchPlanToSummary(zeroMatchAccumulator, {
        candidateCount,
        rankedCount,
        zeroCause,
        rankingVariant,
        rankingAffinityProfile,
        subjectAssignment,
        discoveryMode,
      });
      rankingVariantCounts[rankingVariant] = (rankingVariantCounts[rankingVariant] || 0) + 1;
      if (rankingAffinityProfile) rankingProfileCount++;
      const subjectKey = subjectAssignment?.variant || 'control';
      subjectCounts[subjectKey] = (subjectCounts[subjectKey] || 0) + 1;
      if (subjectAssignment?.inExperiment === true) activeSubjectAssignments++;

    if (rankedCount === 0) {
      logDetail(`   ⏭️ Alert ${alert.id}: 0 matches (${zeroCause}) → skip`);
      continue;
    }
    if (matched.length === 0) {
      funnelIn.alreadySent += 1;
      logDetail(`   ⏭️  Alert ${alert.id}: ${rankedCount} matches, all already sent → skip`);
      continue;
    }

    // Preflight (#3172): drop any job whose live page 404s/times out before
    // it gets baked into the email — data/jobs.json is a crawl snapshot and
    // can lag the job actually being pulled/expired, or the deploy of its
    // per-locale SSG page.
    const rankedForEmail = await rankLiveJobsForEmail(
      matched,
      nlNormLocale(alert.locale),
      jobLiveCheckCache,
      rankingOptions,
      { initialRanked: preflightRanked, check: liveLink.check, failOpen: liveLink.failOpen, checkBudget: liveLink.checkBudget },
    );
    sampleBatchMemory();
    if (rankedForEmail.length === 0) {
      funnelIn.deadLinks += 1;
      logDetail(`   ⏭️  Alert ${alert.id}: ${matched.length} matches, all failed the live-link check → skip`);
      continue;
    }

    // This counter now reflects live candidates selected for the email. An
    // exact count of every live item in the unused tail would recreate the
    // network work this bounded preflight removes.
    totalMatches += rankedForEmail.length;
    const rankingDeliveryId = buildJobEmailDeliveryId({
      surface: 'job_alert',
      surfaceId: alert.id,
      recipientId: alert.email,
      campaignId: TODAY_ISO,
      runId: JOB_EMAIL_RANKING_RUN_ID,
    });
    const autologinEnabled = !autologinDisabledSet.has(alert.email.toLowerCase());
    const builtEmail = buildAlertEmail(
      alert,
      rankedForEmail,
      autologinEnabled,
      { deliveryId: rankingDeliveryId, variant: rankingVariant },
      subjectAssignment,
      { discoveryMode, townPreference },
    );
    const {
      subject,
      html,
      text,
      unsubscribeUrl,
      subjectVariant,
      subjectFreshnessQualified,
    } = builtEmail;

    // Mark the jobs actually shown (the rendered cards) as sent so they rotate
    // out next run. buildAlertEmail renders up to MAX_JOB_CARDS cards.
    // References, not copies — cheap to carry to the post-send persistence step.
    const sentJobs = rankedForEmail.slice(0, MAX_JOB_CARDS);
    if (recipientsWithNewJobs && !discoveryMode && sentJobs.some((job) => isActuallyNewJob(job, now))) {
      recipientsWithNewJobs.add(alert.email.trim().toLowerCase());
    }

    // Per-user send-time (#3798): this channel's own preferred hour first
    // (job_alert_subscribers/{email}), falling back to the subscriber's
    // newsletter-channel hour, then the site-wide global hour. Both doc
    // lookups were already loaded above (zero extra reads) — see
    // jobAlertProfiles/subscriberProfiles.
    let scheduledAt = null;
    let sendTimeSource = null;
    // TARGET_EMAIL/ALLOWED_EMAILS set means this is an operator verification
    // run against specific recipient(s) (parallel to send-newsletter.mjs's
    // --test --target-email) — it must arrive immediately so the operator can
    // confirm the send works, not get deferred to the preferred hour.
    if (!ALLOWED_EMAILS && perUserSendTimeEnabled()) {
      const emailKey = alert.email.toLowerCase();
      const resolved = resolveEffectivePreferredHour({
        subscriberDoc: jobAlertProfiles.get(emailKey) || null,
        fallbackDoc: subscriberProfiles.get(emailKey) || null,
        globalHour: globalPreferredHour,
      });
      if (resolved.hourUtc !== null) {
        scheduledAt = computeScheduledSendAt({ preferredHourUtc: resolved.hourUtc, email: alert.email });
        sendTimeSource = resolved.source;
      }
    }

    let discoveryClaim = null;
    if (discoveryMode && !DRY_RUN && !ALLOWED_EMAILS) {
      try {
        discoveryClaim = await claimDiscoveryDelivery(db, alert.email);
      } catch (error) {
        console.warn('⚠️ Discovery claim unavailable; delivery deferred:', redactEmailAddresses(error?.message));
      }
      if (!discoveryClaim) { runStats.discoveryDeferred++; continue; }
    }
    if (discoveryMode) runStats.discoveryPlanned++;
    // Il numero, non la lista: la closure `buildAcceptedAlertFields` vive finche' l'email
    // e' in coda e non deve trattenere l'intero insieme dei match.
    const matchedCount = matched.length;
    batchEmails.push({
      to: alert.email,
      subject,
      html,
      text,
      alertId: alert.id,
      discoveryClaim,
      discoveryMode,
      ref: alert.ref,
      // The loaded alert doc itself, carried so the post-send batch can ask the
      // cadence engine whether THIS send retires it (#5705) without re-reading
      // Firestore. `ref` alone is not enough: the decay predicate needs the
      // backfill markers, the manual pin and the current cadence_state.
      alert,
      effectiveTier: alert.effectiveTier,
      cadenceManual: alert.cadenceManual === true,
      cadenceIntervalDays: alert.cadenceIntervalDays ?? null,
      matchCount: matched.length,
      // Stato dell'alert allo snapshot caricato: ledger e sentJobIds, con l'updateTime
      // che fa da precondizione dell'intent in WriteBatch (perf-plan PR 4b).
      alertSnapshot: alert.ref ? {
        data: { deliveryLedger: alert.deliveryLedger, sentJobIds: alert.sentJobIds },
        updateTime: alert.__loadedUpdateTime ?? null,
      } : null,
      buildAcceptedAlertFields: (sendResult) => {
        // Gli stessi campi che scriveva il passo post-batch, calcolati con l'esito
        // di QUESTO invio (provider e orario programmato di questa email).
        const emailKey = alert.email.toLowerCase();
        const sub = jobAlertProfiles.get(emailKey) || {};
        const nextState = nextJobAlertCadenceState({
          sub,
          engaged: engagedSinceLastJobAlertSend(sub),
          opened: openedSinceLastJobAlertSend(sub),
          sentAtIso: cadenceSentAtIso,
          provider: sendResult?.provider ?? null,
          scheduledFor: sendResult?.scheduledFor ?? null,
        });
        const decay = decayStampAfterSend({ alert, nextState, sentAtIso: cadenceSentAtIso });
        if (decay) decayedNow++;
        const rankingUpdate = {};
        for (const [index, job] of sentJobs.entries()) {
          Object.assign(rankingUpdate, buildEmbeddedRankingUpdate({
            jobId: stableJobId(job),
            position: job?.ranking?.position || index + 1,
            variant: rankingVariant || 'control',
            FieldValue,
          }));
        }
        return {
          lastMatchedAt: FieldValue.serverTimestamp(),
          matchCount: FieldValue.increment(matchedCount),
          cadence_scheduled_for: sendResult?.scheduledFor ?? null,
          // Limite inferiore del prossimo giorno eleggibile (perf-plan PR 8, solo
          // SHADOW): scritto nello stesso update, nessuna scrittura in piu'.
          [JOB_ALERT_NEXT_ELIGIBLE_FIELD]: cadenceNextEligibleLowerBound({
            alert,
            sentAtIso: cadenceSentAtIso,
            scheduledFor: sendResult?.scheduledFor ?? null,
            decayStamp: decay,
          }),
          ...rankingUpdate,
          ...(decay || {}),
        };
      },
      sentMap,
      sentJobs,
      rankingDeliveryId,
      rankingVariant,
      rankingAffinityProfile,
      subjectExperiment: subjectAssignment.experimentId || JOB_ALERT_SUBJECT_EXPERIMENT_ID,
      subjectExperimentActive: subjectAssignment.inExperiment === true,
      subjectExperimentPeriod: subjectAssignment.periodId || JOB_ALERT_SUBJECT_PERIOD_ID,
      subjectVariant,
      subjectFreshnessQualified,
      consentProof: alertConsentProofs.get(`${alert.email.toLowerCase()}\u0000${alert.id}`) || null,
      unsubscribeUrl,
      scheduledAt,
      sendTimeSource,
    });
    sampleBatchMemory();

    logDetail(`   📬 Alert ${alert.id}: ${matched.length} matches`);
    }

    runStats.planned += batchEmails.length;
    if (DRY_RUN) {
      if (batchEmails.length > 0) logScheduleDistribution(batchEmails, { indent: '   ' });
    } else if (batchEmails.length > 0) {
      for (const email of batchEmails) {
        pendingSendBatch.push(email);
        if (pendingSendBatch.length >= JOB_ALERT_SEND_BATCH_SIZE) {
          await flushPendingSendBatch(JOB_ALERT_SEND_BATCH_SIZE);
        }
      }
    }
    if (quotaExhausted && !DRY_RUN) await flushPendingSendBatch();
    sampleBatchMemory();
    sampledPeakRssBytesAcrossPlan = maxSampledRssBytes(
      sampledPeakRssBytesAcrossPlan,
      sampledPeakRssBytes,
    );
    console.log(`   🧠 Plan batch ${planBatchNumber} memory (sampled max): heap ${(sampledPeakHeapBytes / 1024 / 1024).toFixed(1)} MiB, RSS ${(sampledPeakRssBytes / 1024 / 1024).toFixed(1)} MiB`);
    // Drop the current batch's copied match rows and rendered payloads before
    // the next slice is planned. The callback is awaited by
    // forEachJobAlertPlanBatch, so no subsequent batch can observe these refs.
    batchEmails.length = 0;
    batchPlans.length = 0;
    return !quotaExhausted && runStats.planned < quotaCapacity;
    })
    : Promise.resolve();
  await withRssMetadataStepOutput(async () => {
    await planningBatchPhase;
    jobFeatureStore = null;
    if (!DRY_RUN) await flushPendingSendBatch();
  }, process.env.GITHUB_OUTPUT, () => sampledPeakRssBytesAcrossPlan);
  if (quotaExhausted && alerts.length > runStats.planned) {
    console.log(`   ⏸️ Send budget exhausted after ${runStats.planned} email(s); remaining eligible alerts stay untouched for the next run`);
  }

  // #9314: `Capacity check` → `Total` mixes CPU (planning) and network (the
  // live-link prefetch drains). Log the split so a run shows which one bounds
  // the matching step. The prefetch queue is drained at every memory boundary.
  const prefetchAfterPlanning = livenessPrefetcher.stats();
  console.log(`   ⏱️ Matching split: planning ${(planningMs / 1000).toFixed(1)} s for ${alerts.length} alerts; live-link prefetch ${prefetchAfterPlanning.queued} URL(s), ${prefetchAfterPlanning.pending} pending, ${prefetchAfterPlanning.retained} queue entries retained after the last batch, drained across batches in ${(prefetchDrainMs / 1000).toFixed(1)} s`);
  console.log(`   🧭 Recipient-aware candidate windows: ${JSON.stringify(cursorReasons)} (${cursorCandidateCount} candidate rows before matching)`);
  console.log(`   🎯 Job-email ranking: ${JSON.stringify(rankingVariantCounts)} alerts; ${rankingProfileCount} with a valid affinity profile (profiles ${JSON.stringify(affinityLoadStats)})`);
  console.log(`   🧪 Job-alert subject test: ${JSON.stringify(subjectCounts)} planned alerts; ${activeSubjectAssignments} in experiment (enabled=${JOB_ALERT_SUBJECT_CONFIG.enabled}, rollout=${JOB_ALERT_SUBJECT_CONFIG.rollout}, variants=${JOB_ALERT_SUBJECT_CONFIG.variantIds.join(',')})`);
  zeroMatchAccumulator.discoveryCount -= runStats.discoveryDeferred;
  zeroMatchAccumulator.emptyProfileCount += runStats.discoveryDeferred;
  const zeroMatchSummary = finalizeZeroMatchSummary(zeroMatchAccumulator);
  console.log(`   🧭 Discovery: ${zeroMatchSummary.discoveryCount} empty-profile plans using real popularity; ${runStats.discoveryPlanned} first emails planned; ${runStats.discoveryDeferred} claims deferred (excluded from targeted match yield)`);

  console.log(`\n   Total: ${runStats.planned} emails planned, ${totalMatches} job matches`);

  // Zero-match YIELD of the real alerts: informative only (owner decision
  // 2026-10-04, issue 9060). It is computed on each recipient's "available
  // since my last email" window, so it rises in quiet periods, on a second run
  // of the same day and for criteria the inventory does not carry — none of
  // which is a matcher defect. It is logged and quoted in the monitor report,
  // and it opens or closes nothing.
  const {
    evaluatedAlertCount,
    noEligibleCandidateCount,
    emptyProfileCount,
    zeroMatchCount,
    zeroMatchRate,
    zeroMatchByCause,
  } = zeroMatchSummary;
  const rateLabel = zeroMatchRate === null ? 'n/a' : `${(zeroMatchRate * 100).toFixed(1)}%`;
  if (alerts.length > 0) {
    console.log(`   📉 Zero-match yield (informative): ${zeroMatchCount}/${evaluatedAlertCount} alerts with eligible candidates (${rateLabel}) — by cause: ${JSON.stringify(zeroMatchByCause)}`);
    console.log(`   🪟 No eligible candidates after recipient cursor: ${noEligibleCandidateCount}/${alerts.length} alerts (excluded from the yield rate)`);
    console.log(`   🧭 Empty profiles with no hard/soft signal: ${emptyProfileCount}/${alerts.length} alerts (excluded from the yield rate)`);
  }

  jobAlertMetrics.enter('health');
  // Matcher health: synthetic alerts cut from the active inventory, planned by
  // the same matcher against every open listing. This — not the yield — drives
  // the canonical monitor issue.
  const matcherHealth = runJobAlertMatcherHealth(inventoryJobs, {
    now,
    locationIndex,
    cityToCanton,
    // Matcher health is a small, independent probe set. Keep its memoization
    // separate from the per-batch sender cache so it cannot retain the last
    // audience batch while the report is assembled.
    featureCache: createJobFeatureCache(),
  });
  if (matcherHealth.error) {
    console.warn(`   ⚠️ matcher-health probe failed (non-fatal, deliveries already processed; monitor left untouched) after ${matcherHealth.durationMs} ms: ${redactEmailAddresses(matcherHealth.error)}`);
  } else {
    console.log(`   🩺 Matcher health: ${matcherHealth.passedCount}/${matcherHealth.probeCount} synthetic alerts matched ≥1 job on the active inventory (${matcherHealth.activeInventoryCount} open listings; ${matcherHealth.sampledGroupCount}/${matcherHealth.groupCount} canton×profession groups sampled across ${matcherHealth.cantonCount} cantons, cap ${MATCHER_HEALTH_MAX_PROBES} probes) in ${matcherHealth.durationMs} ms — failures by kind: ${JSON.stringify(matcherHealth.failureByKind)}`);
  }
  const monitorAction = getMatcherHealthMonitorAction({
    probeCount: matcherHealth.probeCount,
    failureCount: matcherHealth.failureCount,
    dryRun: DRY_RUN,
    targeted: Boolean(ALLOWED_EMAILS),
  });
  if (!matcherHealth.error && matcherHealth.probeCount === 0) {
    console.warn('   ⚠️ Matcher health: no synthetic alert could be built from the active inventory (no listing with a canton and a title token) — monitor left untouched');
  }
  if (monitorAction === 'report') {
    // Best-effort diagnostic report: this call sits after the bounded send
    // batches, so any exception here (e.g. a future github-issue-creator.mjs
    // change that adds a non-guarded internal path) must never turn accepted
    // deliveries into a failed run. Same convention as
    // scripts/reconcile-here-usage.mjs's alert-issue try-catch.
    try {
      const { createGithubIssue } = await import('./lib/github-issue-creator.mjs');
      const failureLines = matcherHealth.failures
        .slice(0, 30)
        .map((f) => `- \`${f.kind}\` canton \`${f.canton}\`, profession \`${f.profession || '(none)'}\`, keyword \`${f.keyword}\` (seed job \`${f.sourceJobId}\`): ${f.candidateCount} eligible rows, cause \`${f.zeroCause || 'n/a'}\``)
        .join('\n');
      const causeLines = Object.entries(zeroMatchByCause)
        .sort((a, b) => b[1] - a[1])
        .map(([cause, count]) => `- \`${cause}\`: ${count}`)
        .join('\n');
      await createGithubIssue({
        title: MATCHER_MONITOR_ISSUE_TITLE,
        description: [
          `${matcherHealth.failureCount}/${matcherHealth.probeCount} synthetic job alerts built from the active inventory matched **zero** jobs this run.`,
          'Each synthetic alert carries a profession keyword (a word of a listing\'s own title, or its category label) and that listing\'s canton as hard filters, and is planned by the real matcher (`planAlertMatch`) against every open listing. The listing it was cut from is in that inventory, so a zero is a matcher regression, not a quiet day.',
          `Sample: ${matcherHealth.sampledGroupCount}/${matcherHealth.groupCount} canton×profession groups across ${matcherHealth.cantonCount} cantons (cap ${MATCHER_HEALTH_MAX_PROBES} probes), ${matcherHealth.activeInventoryCount} open listings.`,
          '',
          `Failing probes (first ${Math.min(30, matcherHealth.failures.length)}):`,
          failureLines,
          '',
          `Informative, not a trigger — zero-match yield of the real alerts on their recipient windows: ${zeroMatchCount}/${evaluatedAlertCount} (${rateLabel}); ${noEligibleCandidateCount}/${alerts.length} with no eligible candidates after the recipient cursor; ${emptyProfileCount}/${alerts.length} with an empty profile.`,
          causeLines,
          '',
          'See scripts/lib/job-alert-matcher-health.mjs (probes) and scripts/lib/job-alert-zero-match-diagnosis.mjs (yield causes).',
          'No subscriber PII in this report (synthetic alerts and aggregate counts only).',
        ].join('\n'),
        priority: 3,
        labels: ['automation', 'bug'],
        workflow: 'send-job-alerts',
      });
    } catch (err) {
      console.warn(`   ⚠️ matcher-health issue report failed (non-fatal, deliveries already processed): ${redactEmailAddresses(err.message)}`);
    }
  } else if (monitorAction === 'resolve') {
    // A recovered production run must close the canonical monitor issue;
    // otherwise one transient red run leaves a stale OPEN issue forever.
    try {
      const { resolveGithubIssue } = await import('./lib/github-issue-creator.mjs');
      await resolveGithubIssue(MATCHER_MONITOR_ISSUE_TITLE, {
        workflow: 'send-job-alerts',
      });
    } catch (err) {
      console.warn(`   ⚠️ matcher-health issue recovery failed (non-fatal, continuing to send): ${redactEmailAddresses(err.message)}`);
    }
  }

  if (availability) {
    availability.subscribersEvaluated = evaluatedRecipients.size;
    availability.subscribersWithNewJobs = recipientsWithNewJobs.size;
    availability.emailsAccepted += runStats.sent;
    // A provider cap can prevent evaluating the intended audience. An
    // inventory with no fresh jobs still gives an exact zero.
    availability.complete = zeroMatchSummary.alertCount === alerts.length || genuinelyFreshJobs === 0;
  }
  jobAlertMetrics.set('alertsEligible', funnelIn.eligible);
  jobAlertMetrics.set('emailsPlanned', runStats.planned);
  jobAlertMetrics.set('emailsSent', runStats.sent);
  jobAlertMetrics.set('emailsFailed', runStats.failed);
  // Il funnel esce prima di ogni ritorno anticipato: è il numero che si legge ogni
  // giorno, anche quando non c'è nulla da inviare.
  await printJobAlertFunnel({
    funnelIn,
    zeroMatch: zeroMatchSummary,
    sends: {
      planned: runStats.planned,
      sent: runStats.sent,
      failed: runStats.failed,
      ambiguous: runStats.ambiguous,
      recipients: runStats.recipients,
    },
    retryOutcome,
  });

  if (runStats.planned === 0) {
    console.log('   No matches — no emails to send.');
    return;
  }

  if (DRY_RUN) {
    console.log(`   🔵 DRY RUN — not sending emails (would send ${runStats.planned})`);
  } else {
    if (decayedNow > 0) {
      console.log(`   🪦 Cadence decay recorded for ${decayedNow} backfilled alert(s) — terminal, active untouched`);
    }

    // 6. Personalization enrichment (no-clobber). Consolidate every signal we
    // just read — browsing subdoc (filter usage, viewed-job cities/categories,
    // searches) + the user's own alerts (locations, cantons, sectors, keywords)
    // — into the flat newsletter_subscribers profile fields the matcher,
    // newsletter and employer-blast funnels read. Only MISSING fields are
    // filled, so an explicit user value is never overwritten. Runs every day,
    // progressively enriching profiles that previously had empty location/sector
    // targeting (the "personalization fields missing" half of #2993).
    jobAlertMetrics.enter('enrich');
    const alertsByEmail = new Map();
    for (const alert of alerts) {
      const key = String(alert.email || '').toLowerCase();
      if (!key) continue;
      if (!alertsByEmail.has(key)) alertsByEmail.set(key, []);
      alertsByEmail.get(key).push(alert);
    }
    const enrichTargets = [];
    for (const key of alertsByEmail.keys()) {
      // Only enrich an existing subscriber doc — never create an orphan record.
      if (!subscriberDocExists.has(key)) continue;
      const patch = derivePersonalizationPatch({
        subscriber: subscriberProfiles.get(key) || null,
        personalization: personalizationRaw.get(key) || null,
        alerts: alertsByEmail.get(key),
        // Strongest signal: the job this subscriber last clicked in an email.
        clicked: clickedJobMeta(lastClickedUrlByEmail.get(key), locationIndex),
      });
      if (patch) enrichTargets.push({ key, patch });
    }
    if (enrichTargets.length > 0) {
      await commitInChunks(db, enrichTargets, (batch, { key, patch }) => {
        batch.set(db.collection('newsletter_subscribers').doc(key), {
          ...patch,
          personalization_enriched_at: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        }, { merge: true });
      });
      console.log(`   🧬 Personalization enriched: ${enrichTargets.length} subscriber profile(s)`);
    }
  }

  console.log('\n🔔 Job Alert Matching — Done.');
}

// Riga `JOBALERT_METRICS` + tabella nel Job Summary (perf-plan PR 1). Esce
// anche quando main() termina in anticipo o con un errore: il costo di una run
// che muore a metà è proprio quello che serve leggere.
export function emitJobAlertMetrics({ metrics = jobAlertMetrics, log = console.log } = {}) {
  try {
    const mode = DRY_RUN ? 'DRY RUN' : (ALLOWED_EMAILS ? 'TEST' : 'LIVE');
    const snapshot = metrics.snapshot({
      date: TODAY_ISO,
      mode,
      indexMode: resolveCandidateIndexConfig().mode,
    });
    log(formatJobAlertMetricsLine(snapshot));
    if (writeJobAlertStepSummary(formatJobAlertMetricsMarkdown(snapshot))) {
      log('   📝 Metriche per fase aggiunte al Job Summary');
    }
    return snapshot;
  } catch (error) {
    console.warn(`   ⚠️  JOBALERT_METRICS non emesse: ${redactEmailAddresses(error?.message || error)}`);
    return null;
  }
}

async function runMain() {
  try {
    const availability = process.argv.includes('--measure-primary-availability') && !DRY_RUN && !ALLOWED_EMAILS
      ? { day: TODAY_ISO, subscribersEvaluated: 0, subscribersWithNewJobs: 0, emailsAccepted: 0, complete: false }
      : undefined;
    await main({ availability });
    if (availability) {
      try {
        const { recordJobAlertAvailability } = await import('./lib/job-alert-availability-monitor.mjs');
        const row = await recordJobAlertAvailability(await getFirestoreAdmin(), {
          ...availability,
          measuredAt: new Date().toISOString(),
        });
        console.log('JOB_ALERT_AVAILABILITY', JSON.stringify(row));
      } catch (error) {
        console.warn(`::warning::Job-alert availability monitoring failed: ${redactEmailAddresses(error?.message)}`);
      }
    }
  } finally {
    emitJobAlertMetrics();
  }
}

// Only run main() when executed directly (not when imported by tests).
const isEntryPoint = (() => {
  try {
    return process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  runMain().catch((err) => {
    console.error('Fatal error:', redactEmailAddresses(err?.stack || err));
    process.exit(1);
  });
}

export {
  main as runJobAlertsMain,
  buildAlertEmail,
  persistJobAlertProviderAttempt,
  persistJobAlertProviderAttemptTx,
  finalizeJobAlertDeliveryAttempt,
  finalizeJobAlertDeliveryAttemptTx,
  onSentComposed,
  filterLiveJobs,
  jobPageUrl,
  createJobLivenessPrefetcher,
  planAlertMatch,
  rankLiveJobsForEmail,
  runJobAlertMatcherHealth,
  sendBatch,
  processRetryQueue,
  enqueueFailedEmails,
};
