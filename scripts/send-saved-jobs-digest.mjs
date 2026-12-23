#!/usr/bin/env node
import { htmlToText } from '../functions/src/lib/mimeMessage.js';
import { signAutologinHrefs } from '../services/newsletterUrls.mjs';
import { readJsonFile } from './lib/read-large-json.mjs';
import { renderEmailPreview } from '../functions/src/lib/emailPreview.js';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * send-saved-jobs-digest.mjs — weekly reminder email for users' saved jobs.
 *
 * Queries the `savedJobs` collection group and sends one email per user listing
 * what they saved — with an "expired" badge for listings pruned from
 * data/jobs.json since — plus a small "potrebbero interessarti anche" block.
 * Application intents are deliberately not cards in this channel anymore: the
 * separate application-intent sender owns that one-shot lifecycle. When an
 * account also has a consented application intent, the signal may still feed
 * recommendation ranking below, without activating or changing this channel.
 *
 * ACTIVATION (owner decision 2026-10-02). Saving a listing activates this
 * channel: services/savedJobsService.ts writes `users/{uid}.savedJobsDigest
 * .optedIn = true` (with `activationSource: 'saved_job'`) in a transaction,
 * only when the digest was never decided. The switch in /profilo/ is the
 * other writer. `optedOut === true` is the person's explicit stop (the link
 * below, the switch, "stop all") and a later save never overrides it; see
 * services/savedJobsDigestActivation.mjs for the three states. Accounts that
 * saved before the change were activated once on 2026-10-05 by
 * scripts/backfill-saved-jobs-digest-optin.mjs (never-decided digests only).
 * An application intent is only a recommendation signal here and cannot
 * activate this recurring digest.
 *
 * Delivery additionally requires the `newsletter_subscribers/{email}` record
 * and the shared suppression predicate, but never a double-opt-in proof. A
 * saver normally has that record already: a sign-in is the registration act
 * (services/authService.ts) and saving requires being signed in. It is
 * required because it is where the provider webhooks record a bounce or a
 * complaint; for an address without it they record nothing
 * (UNKNOWN_RECIPIENT, functions/src/lib/subscriberReactivation.js), and a
 * complaint about this digest would then never stop it.
 *
 * ACCOUNTS WITHOUT THAT RECORD (owner decision 2026-10-03, "includili al
 * salvataggio"). About 3% of the accounts created in early September have no
 * record at all (a sign-in whose registration write failed, see
 * scripts/lib/authSignupSubscriberMetrics.mjs), so a save activated a digest
 * nobody received. For an account whose digest is on, this sender now creates
 * the record itself, right before the first send: the address Firebase Auth
 * holds for the uid, only when Auth marks it verified and it matches the
 * profile (scripts/lib/verifiedAccountEmail.mjs), and only the digest's own
 * marker on it (`buildSavedJobsDigestAnchor`). That record is not a
 * subscription: it carries no status, terms, consent or creation stamp, and
 * `hasSubscriptionBasis`/`hasNewsletterSubscriberRecord` refuse it whatever a
 * webhook writes on it later (functions/src/lib/subscriberConsent.js), so the
 * newsletter, the daily brief, the lifecycle mails, the paid-ad blast and the
 * job-alert backfill all keep skipping the address. The browser cannot create
 * it (firestore.rules admits no create without a consent basis), hence here.
 *
 * The channel-specific preference stays on the user document and must never
 * mutate `newsletter_subscribers` or `job_alert_subscribers/*`. An explicit
 * unsubscribe, legacy stop-all flag or hard address suppression reaches this
 * sender through the shared predicate (see functions/src/lib/emailSuppression.js).
 *
 * Every email carries a working one-click unsubscribe (link in the HTML and
 * text parts, RFC 8058 List-Unsubscribe header) to savedJobsDigestUnsubscribe.
 * The link is signed with NEWSLETTER_SECRET, so a run without it refuses to
 * send rather than mail a link that cannot unsubscribe.
 *
 * Env:
 *   GOOGLE_APPLICATION_CREDENTIALS — Firebase service account for Firestore
 *   NEWSLETTER_SECRET — HMAC secret for the unsubscribe token (shared with
 *     jobAlertUnsubscribe/newsletterManageSubscription — same secret, distinct
 *     per-channel token prefix so tokens don't cross channels). Required
 *     unless --dry-run.
 *   TARGET_EMAIL — limit send to one address (test mode)
 *   --dry-run — build emails but don't send
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCantonResolvers } from '../build-plugins/shared/cantonResolvers.mjs';
import { activeJobPersistedSlugForLocale } from './lib/active-job-route-slug.mjs';
import { isCrossChannelStop } from '../services/emailSuppression.mjs';
import {
  buildSavedJobsDigestAnchor,
  ensureSavedJobsDigestAnchor,
  isUnmarkedSavedJobsDigestRecord,
  markSavedJobsDigestRecord,
} from './lib/savedJobsDigestAnchor.mjs';
import { savedJobsDigestChoice } from '../services/savedJobsDigestActivation.mjs';
import { deriveSavedJobsAlertCriteria } from '../services/savedJobsAlertCriteria.ts';
import { SLUG_TABLES } from '../services/routeSlugs.data.ts';
// The card renderer is shared with the one-shot application-intent reminder,
// so logo, salary, contract, location, date and sector stay aligned across
// both email channels.
import { renderJobCard as renderSharedJobCard, formatPostedDate } from '../services/newsletter/jobCard.mjs';
import { renderRecommendedBlock } from '../services/newsletter/recommendedBlock.mjs';
import { renderEmailEngagementBanners } from '../functions/src/lib/emailEngagementBanners.js';
import { getFirestoreDb } from './lib/firestore-admin.mjs';
import { buildDeliveryDocId } from '../functions/src/lib/deliveryDocId.js';
import { dataControllerFooterLine } from '../functions/src/lib/dataControllerIdentity.js';
import {
  APPLICATION_INTENT_CONSENT_VERSION,
  APPLICATION_INTENTS_COLLECTION,
} from '../functions/src/applicationIntentConstants.js';
import {
  canUseApplicationIntentForRanking,
  isApplicationIntentAccountDeleted,
} from '../functions/src/applicationIntentPrivacy.js';
// localePathPrefix aliased to the local name this script has always used —
// the implementation is the canonical shared helper (also used by
// send-newsletter.mjs, send-job-alerts.mjs, AGENTS.md #6).
import { localePathPrefix } from './lib/articleContent.mjs';
import {
  createApplicationIntentReminderFeatureCache,
  rankSimilarApplicationJobs,
  snapshotData,
} from './lib/applicationIntentReminder.mjs';
import { verifiedEmailForUid } from './lib/verifiedAccountEmail.mjs';
import { createSenderMetrics, emitSenderMetrics } from './lib/sender-metrics.mjs';
import { installFirestoreOpCounterOnAdminSdk } from './lib/firestore-op-counter.mjs';
import { bulkCascadeOptions } from './lib/bulk-send-throttle.mjs';
import { createSavedJobsDigestClaimer } from './lib/saved-jobs-digest-claim.mjs';
import { isOpenJobAlertJob } from './lib/job-alert-newness.mjs';
import { selectLiveListingInventoryInSourceOrder } from './lib/active-job-liveness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const JOBS_PATH = path.join(ROOT, 'data', 'jobs.json');
const BASE_URL = 'https://frontaliereticino.ch';
const IMAGE_CDN_BASE = 'https://cdn.frontaliereticino.ch';
const FROM_EMAIL = 'Frontaliere Ticino <alerts@frontaliereticino.ch>';
const DRY_RUN = process.argv.includes('--dry-run');

/**
 * Per-phase telemetry (perf-plan email senders, D4): one `SAVEDJOBS_METRICS` line per
 * run plus a table in the Job Summary.
 */
export const SAVED_JOBS_DIGEST_PHASES = Object.freeze(['load', 'users', 'send', 'persist']);
export const savedJobsMetrics = createSenderMetrics({ tag: 'SAVEDJOBS', phases: SAVED_JOBS_DIGEST_PHASES });
export const APPLICATION_INTENT_RETENTION_DAYS = 90;
const MAX_DIGEST_ENTRIES = 20; // one bounded message across both source lists
const MAX_APPLICATION_INTENTS_LISTED = 5; // application reminders take priority
const MAX_RECOMMENDATIONS = 3;
export const APPLICATION_INTENT_COLLECTION = APPLICATION_INTENTS_COLLECTION;

/**
 * Decide whether this particular recurring channel may send.
 *
 * The user profile is the channel activation/opt-out source; the email-keyed
 * subscriber is the registration/suppression source. `savedJobsDigest.optedIn`
 * is required: the save path or the switch in /profilo/ writes it. A saved-job
 * document alone (without the activation the save path or the 2026-10-05
 * backfill writes) and an
 * application intent are not an activation.
 */
export function isSavedJobsDigestEligible(userData, subscriberData, _legacyOptions = undefined) {
  const digest = userData?.savedJobsDigest || {};
  if (digest.optedOut === true) return false;
  if (digest.optedIn !== true) return false;
  if (!subscriberData || isCrossChannelStop(subscriberData)) {
    return false;
  }
  return true;
}

// The address record for an account with no central row, and the marker on a
// legacy row with no relationship, live in scripts/lib/savedJobsDigestAnchor.mjs:
// the application-intent reminder creates the same record.
export {
  buildSavedJobsDigestAnchor,
  ensureSavedJobsDigestAnchor,
  isUnmarkedSavedJobsDigestRecord,
  markSavedJobsDigestRecord,
} from './lib/savedJobsDigestAnchor.mjs';

// Brand palette — same tokens/values as buildAlertEmail in send-job-alerts.mjs
// so the job-alert and saved-jobs-digest emails read as one product.
const BRAND_ORANGE = '#f97316';
const BRAND_DARK = '#0f172a';
const LIGHT_BG = '#f1f5f9';
const WHITE = '#ffffff';
const MUTED = '#64748b';
const CARD_BG = '#f8fafc';
const MUTED_ON_DARK = '#94a3b8';

const TARGET_EMAIL_RAW = (process.env.TARGET_EMAIL || '').trim().toLowerCase();
if (TARGET_EMAIL_RAW) {
  // This repository and its Actions logs are public: no recipient address in a log line.
  console.log('🎯 TARGET_EMAIL set — limiting send to one address');
}

// Same apex-domain requirement as jobAlertUnsubscribe/newsletterManageSubscription
// — List-Unsubscribe URL must live on the sending domain or the URL↔From-domain
// mismatch trips spam filters. Proxied to the savedJobsDigestUnsubscribe Cloud
// Function by the Cloudflare Worker (infra/cloudflare-worker/locale-router.js).
const UNSUB_URL = `${BASE_URL}/disiscrivi-promemoria-salvati/`;

const cantonSlugFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-url-slugs.json'), 'utf8'));
const municipalitiesFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-municipalities.json'), 'utf8'));
const { resolveCantonSection, resolveJobCanton } = createCantonResolvers({ cantonSlugFile, municipalitiesFile });

function legacyJobBoardUrl(locale) {
  return `${BASE_URL}${localePathPrefix(locale)}/${resolveCantonSection(locale, 'TI')}/`;
}

function jobPageUrl(job, locale) {
  const cantonCode = resolveJobCanton({ canton: job.canton, location: job.location });
  const jobBoardPath = resolveCantonSection(locale, cantonCode);
  const localizedJobBoardPath = `${localePathPrefix(locale)}/${jobBoardPath}`;
  const slug = activeJobPersistedSlugForLocale(job, locale);
  return slug ? `${BASE_URL}${localizedJobBoardPath}/${slug}/` : legacyJobBoardUrl(locale);
}

function jobTitle(job, locale) {
  return job.titleByLocale?.[locale] || job.titleByLocale?.it || job.title || '';
}

// The saved-jobs section of the personal area lives at the real `profile`
// route (`/profilo/` it, `/profile/` en, `/profil/` de, `tableau-de-bord`
// sibling for fr — see services/routeSlugs.data.ts), not at `/area-personale/`,
// which is not a route anywhere in services/router.ts and falls through to
// the SPA's 404 screen. SLUG_TABLES is the same shared table router.ts reads,
// so this can't drift from the real route the way a hand-typed path did.
function profileUrl(locale) {
  const slug = SLUG_TABLES[locale]?.profile || SLUG_TABLES.it.profile;
  return `${BASE_URL}${localePathPrefix(locale)}/${slug}/`;
}

// ── Firebase Admin SDK (lazy init, same pattern as send-job-alerts.mjs) ─────

let _db = null;

export function __setFirestoreAdminForTest(fakeDb) {
  _db = fakeDb;
}

async function getFirestoreAdmin() {
  if (_db) return _db;
  _db = await getFirestoreDb();
  return _db;
}

// ── data/jobs.json, indexed by id ────────────────────────────────────────

let _jobsForTest = null;
export function __setJobsForTest(jobs) {
  _jobsForTest = jobs;
}

function loadJobsById(nowMs = Date.now()) {
  const jobs = _jobsForTest || readJsonFile(JOBS_PATH);
  const byId = new Map();
  const liveJobs = selectLiveListingInventoryInSourceOrder(
    (Array.isArray(jobs) ? jobs : []).filter((job) => isOpenJobAlertJob(job, nowMs)),
  );
  for (const job of liveJobs) byId.set(job.id, job);
  return byId;
}

const APPLICATION_INTENT_TIMESTAMP_FIELDS = Object.freeze([
  'timestamp',
  'createdAt',
  'created_at',
  'occurredAt',
  'occurred_at',
  'intentAt',
  'intent_at',
  'clickedAt',
  'clicked_at',
]);

const APPLICATION_INTENT_CONSENT_VERSION_FIELDS = Object.freeze([
  'consentVersion',
  'consent_version',
  'termsVersion',
  'terms_version',
  'policyVersion',
  'version',
]);

const APPLICATION_INTENT_CONSENT_TEXT_FIELDS = Object.freeze([
  'consentText',
  'consent_text',
  'termsText',
  'terms_text',
  'textShown',
  'text_shown',
  'shownText',
]);

const APPLICATION_INTENT_CONSENT_ACCEPTANCE_FIELDS = Object.freeze([
  'consentGiven',
  'consent_given',
]);

const APPLICATION_INTENT_JOB_ID_FIELDS = Object.freeze([
  'jobId',
  'job_id',
  'listingId',
  'listing_id',
  'jobIdentifier',
]);

const APPLICATION_INTENT_JOB_SLUG_FIELDS = Object.freeze([
  'jobSlug',
  'job_slug',
  'slug',
]);

const APPLICATION_INTENT_TERMINAL_STATUSES = new Set([
  'completed',
  'submitted',
  'cancelled',
  'canceled',
  'deleted',
  'withdrawn',
  'closed',
]);

function isNonEmpty(value) {
  return typeof value === 'string' ? value.trim().length > 0 : value != null;
}

function timestampMillis(value) {
  if (value && typeof value.toMillis === 'function') {
    const millis = value.toMillis();
    return Number.isFinite(millis) ? millis : null;
  }
  if (value && typeof value.seconds === 'number') {
    const nanos = typeof value.nanoseconds === 'number' ? value.nanoseconds : 0;
    const millis = value.seconds * 1000 + Math.floor(nanos / 1e6);
    return Number.isFinite(millis) ? millis : null;
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const millis = Date.parse(value);
    return Number.isFinite(millis) ? millis : null;
  }
  return null;
}

export function applicationIntentTimestamp(data) {
  for (const field of APPLICATION_INTENT_TIMESTAMP_FIELDS) {
    const millis = timestampMillis(data?.[field]);
    if (millis !== null) return millis;
  }
  return null;
}

function applicationIntentExpiry(data) {
  if (Object.prototype.hasOwnProperty.call(data || {}, 'expiresAt')) {
    return timestampMillis(data.expiresAt);
  }
  if (Object.prototype.hasOwnProperty.call(data || {}, 'retentionUntil')) {
    return timestampMillis(data.retentionUntil);
  }
  return null;
}

function hasApplicationIntentConsent(data) {
  const hasExplicitNegative = APPLICATION_INTENT_CONSENT_ACCEPTANCE_FIELDS.some((field) => data?.[field] === false);
  if (hasExplicitNegative) return false;
  const hasExplicitPositive = APPLICATION_INTENT_CONSENT_ACCEPTANCE_FIELDS.some((field) => data?.[field] === true);
  const hasVersion = APPLICATION_INTENT_CONSENT_VERSION_FIELDS.some((field) => isNonEmpty(data?.[field]));
  const hasText = APPLICATION_INTENT_CONSENT_TEXT_FIELDS.some((field) => isNonEmpty(data?.[field]));
  if (!hasVersion || !hasText) return false;

  // The canonical server writer records the versioned disclosure and text,
  // rather than a second boolean. Legacy shapes must still carry an explicit
  // positive flag, and every explicit negative flag wins.
  const canonicalProof = data?.consentVersion === APPLICATION_INTENT_CONSENT_VERSION
    && isNonEmpty(data?.consentText);
  return hasExplicitPositive || canonicalProof;
}

/**
 * An application intent is a reminder signal, not proof of a submitted
 * application. Keep the retention and consent boundary here so every caller
 * (including a future replay path) makes the same privacy decision.
 */
export function isApplicationIntentEligible(data, nowMs = Date.now()) {
  if (!data || typeof data !== 'object') return false;
  if (!hasApplicationIntentConsent(data)) return false;
  if (data.optedOut === true || data.reminderOptedOut === true || data.reminder_opted_out === true) return false;

  const deletionFields = [
    'deletedAt',
    'deleted_at',
    'erasedAt',
    'erased_at',
    'retentionPurgedAt',
    'retention_purged_at',
    'cancelledAt',
    'cancelled_at',
    'consentRevokedAt',
    'consent_revoked_at',
  ];
  if (deletionFields.some((field) => data[field] != null)) return false;
  if (data.applicationCompleted === true || data.application_completed === true) return false;
  if (data.completedAt != null || data.completed_at != null) return false;

  const status = String(data.status || '').trim().toLowerCase();
  if (APPLICATION_INTENT_TERMINAL_STATUSES.has(status)) return false;

  const occurredAt = applicationIntentTimestamp(data);
  if (occurredAt === null || occurredAt > nowMs) return false;
  const hasExplicitExpiry = Object.prototype.hasOwnProperty.call(data, 'expiresAt')
    || Object.prototype.hasOwnProperty.call(data, 'retentionUntil');
  if (hasExplicitExpiry) {
    const expiresAt = applicationIntentExpiry(data);
    if (expiresAt === null || expiresAt <= nowMs) return false;
    if (expiresAt > occurredAt + APPLICATION_INTENT_RETENTION_DAYS * 86400000) return false;
    return true;
  }
  return nowMs - occurredAt <= APPLICATION_INTENT_RETENTION_DAYS * 86400000;
}

function jobMatchesIdentity(job, candidate) {
  const value = String(candidate || '').trim();
  if (!value || !job) return false;
  if (String(job.id || '').trim() === value) return true;
  if (String(job.slug || '').trim() === value) return true;
  if (Object.values(job.slugByLocale || {}).some((slug) => String(slug || '').trim() === value)) return true;
  const companyKey = String(job.companyKey || '').trim() || 'unknown-company';
  const canonicalSlug = String(job.slugByLocale?.it || job.slug || '').trim();
  if (canonicalSlug && `${companyKey}:${canonicalSlug}` === value) return true;
  if (job.id && `${companyKey}:id:${String(job.id).trim()}` === value) return true;
  return String(job.url || '').trim() === value || String(job.applyUrl || '').trim() === value;
}

/**
 * The linear reference version of `resolveApplicationIntentJob` (one scan of the
 * whole inventory per candidate). Kept so tests can prove the indexed version
 * returns exactly the same job; nothing in the send path calls it.
 */
export function resolveApplicationIntentJobLinear(data, documentId, jobsById) {
  const nestedJob = data?.job && typeof data.job === 'object' ? data.job : {};
  const nestedListing = data?.listing && typeof data.listing === 'object' ? data.listing : {};
  const directCandidates = [
    ...APPLICATION_INTENT_JOB_ID_FIELDS.map((field) => data?.[field]),
    nestedJob.id,
    nestedListing.id,
    data?.id,
    documentId,
  ];
  for (const candidate of directCandidates) {
    if (jobsById.has(candidate)) return jobsById.get(candidate);
    for (const job of jobsById.values()) {
      if (jobMatchesIdentity(job, candidate)) return job;
    }
  }

  const identityCandidates = [
    data?.jobKey,
    data?.job_key,
    ...APPLICATION_INTENT_JOB_SLUG_FIELDS.map((field) => data?.[field]),
    nestedJob.jobKey,
    nestedJob.slug,
    nestedListing.jobKey,
    nestedListing.slug,
    data?.jobUrl,
    data?.job_url,
    data?.url,
  ];
  for (const candidate of identityCandidates) {
    for (const job of jobsById.values()) {
      if (jobMatchesIdentity(job, candidate)) return job;
    }
  }
  return null;
}

/**
 * Every identity string `jobMatchesIdentity` accepts for a job, computed with the
 * SAME expressions (so the index and the predicate cannot drift apart).
 */
function jobIdentityStrings(job) {
  const out = [];
  if (!job) return out;
  const push = (value) => { const text = String(value ?? '').trim(); if (text) out.push(text); };
  push(job.id);
  push(job.slug);
  for (const slug of Object.values(job.slugByLocale || {})) push(slug);
  const companyKey = String(job.companyKey || '').trim() || 'unknown-company';
  const canonicalSlug = String(job.slugByLocale?.it || job.slug || '').trim();
  if (canonicalSlug) out.push(`${companyKey}:${canonicalSlug}`);
  if (job.id) out.push(`${companyKey}:id:${String(job.id).trim()}`);
  push(job.url);
  push(job.applyUrl);
  return out;
}

// One identity index per jobs Map, cached by the Map's IDENTITY (a WeakMap: it dies with the
// Map). CONTRACT: the Map built by `loadJobsById` is never mutated after loading, so the
// index is built once per run (perf-plan email senders, D3). As a cheap guard against the
// common mutations a size change also rebuilds it; replacing an entry in place keeps the
// size and is NOT detected, so a caller that does that must call
// `invalidateApplicationIntentIdentityIndex(jobsById)` (the tests swap inventories that way).
const identityIndexCache = new WeakMap();

export function invalidateApplicationIntentIdentityIndex(jobsById) {
  identityIndexCache.delete(jobsById);
}

/**
 * `identity string → first job (in Map insertion order) whose identity set contains it`:
 * exactly what the linear `for (const job of jobsById.values())` scan returns.
 */
function identityIndexFor(jobsById) {
  const cached = identityIndexCache.get(jobsById);
  if (cached && cached.size === jobsById.size) return cached.index;
  const index = new Map();
  for (const job of jobsById.values()) {
    for (const identity of jobIdentityStrings(job)) {
      if (!index.has(identity)) index.set(identity, job);
    }
  }
  identityIndexCache.set(jobsById, { size: jobsById.size, index });
  return index;
}

/** Resolve only against the current jobs index; stale or unidentifiable intents are omitted. */
export function resolveApplicationIntentJob(data, documentId, jobsById) {
  const nestedJob = data?.job && typeof data.job === 'object' ? data.job : {};
  const nestedListing = data?.listing && typeof data.listing === 'object' ? data.listing : {};
  const index = identityIndexFor(jobsById);
  const lookup = (candidate) => {
    const value = String(candidate || '').trim();
    return value ? (index.get(value) ?? null) : null;
  };
  const directCandidates = [
    ...APPLICATION_INTENT_JOB_ID_FIELDS.map((field) => data?.[field]),
    nestedJob.id,
    nestedListing.id,
    data?.id,
    documentId,
  ];
  for (const candidate of directCandidates) {
    if (jobsById.has(candidate)) return jobsById.get(candidate);
    const match = lookup(candidate);
    if (match) return match;
  }

  const identityCandidates = [
    data?.jobKey,
    data?.job_key,
    ...APPLICATION_INTENT_JOB_SLUG_FIELDS.map((field) => data?.[field]),
    nestedJob.jobKey,
    nestedJob.slug,
    nestedListing.jobKey,
    nestedListing.slug,
    data?.jobUrl,
    data?.job_url,
    data?.url,
  ];
  for (const candidate of identityCandidates) {
    const match = lookup(candidate);
    if (match) return match;
  }
  return null;
}

/** Convert one consented, recent Firestore intent into a live digest card. */
export function buildApplicationIntentEntry(documentSnapshot, jobsById, locale, nowMs = Date.now()) {
  const data = snapshotData(documentSnapshot);
  if (!isApplicationIntentEligible(data, nowMs)) return null;
  const job = resolveApplicationIntentJob(data, documentSnapshot?.id, jobsById);
  if (!job) return null;
  return {
    id: job.id,
    applicationIntent: true,
    intentAt: applicationIntentTimestamp(data),
    expired: false,
    url: jobPageUrl(job, locale),
    title: jobTitle(job, locale),
    company: job.company || '',
    canton: job.canton || null,
    location: job.location || job.addressLocality || null,
    postedDate: job.postedDate || null,
    sector: job.sector || job.category || null,
    category: job.category || null,
    companyKey: job.companyKey || null,
    firstSeenAt: job.firstSeenAt || null,
    salaryMin: job.salaryMin ?? null,
    salaryMax: job.salaryMax ?? null,
    currency: job.currency || null,
    baseSalary: job.baseSalary || null,
    contract: job.contract || null,
    sourceJob: job,
    applicationMode: data.application_mode || job.applyMode || 'external',
  };
}

/** Return only a verified account uid; anonymous producer identifiers cannot receive email reminders. */
export function applicationIntentUid(documentSnapshot) {
  const collection = documentSnapshot?.ref?.parent;
  const parentDocument = collection?.parent;
  const data = snapshotData(documentSnapshot);

  if (collection?.id === APPLICATION_INTENT_COLLECTION && parentDocument?.parent?.id === 'users') {
    const pathUid = String(parentDocument.id || '').trim();
    if (!pathUid) return null;
    const conflictingUid = ['uid', 'userId', 'accountUid'].some((field) => (
      data[field] != null && String(data[field]).trim() !== pathUid
    ));
    if (conflictingUid) return null;
    if (data.identifierType != null && data.identifierType !== 'firebase_uid') return null;
    if (data.identifier != null && String(data.identifier).trim() !== pathUid) return null;
    return pathUid;
  }

  if (data.identifierType !== 'firebase_uid') return null;
  return String(data.identifier || '').trim() || null;
}

/**
 * Union both source lists by live job id. Application reminders are kept first
 * (up to their own cap), so a long saved list cannot crowd out the higher
 * intent signal; a job present in both sources renders exactly once.
 */
export function mergeDigestEntries(
  savedEntries = [],
  applicationIntentEntries = [],
  { maxEntries = MAX_DIGEST_ENTRIES, maxApplicationIntents = MAX_APPLICATION_INTENTS_LISTED } = {},
) {
  const totalCap = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : MAX_DIGEST_ENTRIES;
  const intentCap = Math.min(
    totalCap,
    Number.isFinite(maxApplicationIntents)
      ? Math.max(0, Math.floor(maxApplicationIntents))
      : MAX_APPLICATION_INTENTS_LISTED,
  );
  const latestIntentByJob = new Map();
  for (const entry of applicationIntentEntries) {
    if (!entry?.id) continue;
    const previous = latestIntentByJob.get(entry.id);
    if (!previous || (entry.intentAt || 0) >= (previous.intentAt || 0)) latestIntentByJob.set(entry.id, entry);
  }
  const selectedIntents = [...latestIntentByJob.values()]
    .sort((a, b) => (b.intentAt || 0) - (a.intentAt || 0))
    .slice(0, intentCap);
  const intentIds = new Set(selectedIntents.map((entry) => entry.id));
  const latestSavedByJob = new Map();
  for (const entry of savedEntries) {
    if (!entry?.id || intentIds.has(entry.id)) continue;
    const previous = latestSavedByJob.get(entry.id);
    if (!previous || (entry.savedAt || 0) >= (previous.savedAt || 0)) latestSavedByJob.set(entry.id, entry);
  }
  const savedLimit = Math.max(0, totalCap - selectedIntents.length);
  const selectedSaved = [...latestSavedByJob.values()]
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    .slice(0, savedLimit);
  return {
    savedEntries: selectedSaved,
    applicationIntentEntries: selectedIntents,
  };
}

// ── Scoped unsubscribe token — must match generateSavedJobsDigestUnsubToken
// in functions/src/savedJobsDigestUnsubscribe.js exactly. Recomputed inline
// (not imported) because functions/ has no bundler and cannot be imported
// from scripts/ — same constraint documented in
// functions/src/lib/emailSuppression.js (shim/re-export, never the reverse). ──

function makeUnsubscribeUrl(uid, email, locale = 'it') {
  const secret = process.env.NEWSLETTER_SECRET;
  if (!secret) return profileUrl(locale);
  const token = createHmac('sha256', secret).update(`saved_jobs_digest_unsub:${uid}`).digest('hex');
  return `${UNSUB_URL}?uid=${encodeURIComponent(uid)}&email=${encodeURIComponent(email)}&token=${token}`;
}

// ── i18n strings ──────────────────────────────────────────────────────────

function normalizeDigestCounts(counts) {
  if (typeof counts === 'number') return { savedCount: counts, intentCount: 0 };
  return counts || {};
}

const EMAIL_STRINGS = {
  it: {
    subject: (counts) => {
      const { savedCount = 0, intentCount = 0 } = normalizeDigestCounts(counts);
      return intentCount > 0
        ? (savedCount > 0
          ? '📌 I tuoi annunci e candidature da verificare — promemoria settimanale'
          : '📝 Hai completato la candidatura? — promemoria settimanale')
        : `📌 I tuoi ${savedCount} lavor${savedCount === 1 ? 'o salvato' : 'i salvati'} — promemoria settimanale`;
    },
    preheader: 'Un riepilogo settimanale di quello che hai messo da parte.',
    heroTitle: 'I tuoi lavori salvati',
    heroDesc: 'Promemoria settimanale — nessuno di questi è andato perso.',
    sectionLabel: '📌 Salvati',
    sectionTitle: 'I lavori che hai messo da parte',
    sectionDesc: 'Dal più recente al più vecchio, con l\'annuncio ancora attivo dove disponibile.',
    manageCta: 'Vai ai salvati →',
    applicationSectionLabel: '📝 Candidature',
    applicationSectionTitle: 'Hai già completato queste candidature?',
    applicationSectionDesc: 'Hai cliccato su «Candidati»: controlla sul sito dell’azienda se la procedura è terminata.',
    applicationIntentNotice: 'Questo promemoria registra un clic su «Candidati», non presume che la candidatura sia stata completata.',
    applicationIntentBadge: 'Da verificare',
    newBadge: '✨ NUOVA',
    expiredBadge: 'Annuncio scaduto',
    at: 'presso',
    postedOn: 'Pubblicato il',
    viewJob: 'Vedi annuncio →',
    manageLink: 'Gestisci i salvati nella tua area personale',
    recoTitle: '✨ Potrebbero interessarti anche',
    closer: 'Ricevi questa email perché hai salvato almeno un lavoro. Puoi disiscriverti in ogni momento.',
    intentCloser: 'Ricevi anche un promemoria perché hai cliccato su «Candidati». Puoi disiscriverti in ogni momento.',
    closerSign: 'Alla prossima. ☕',
    footerSentTo: (email) => `Questa email è stata inviata a ${email} perché hai almeno un lavoro salvato su Frontaliere Ticino.`,
    unsubLine: 'Disiscriviti da questo promemoria (i tuoi altri alert non vengono toccati):',
    unsubLink: 'Disiscriviti dal promemoria settimanale',
    textViewAllLine: 'Gestisci i salvati:',
    textUnsubLine: 'Disiscriviti da questo promemoria:',
  },
  en: {
    subject: (counts) => {
      const { savedCount = 0, intentCount = 0 } = normalizeDigestCounts(counts);
      return intentCount > 0
        ? (savedCount > 0
          ? '📌 Your saved jobs and applications to check — weekly reminder'
          : '📝 Did you complete your application? — weekly reminder')
        : `📌 Your ${savedCount} saved job${savedCount === 1 ? '' : 's'} — weekly reminder`;
    },
    preheader: 'A weekly recap of what you bookmarked.',
    heroTitle: 'Your saved jobs',
    heroDesc: "Weekly reminder — none of these are lost.",
    sectionLabel: '📌 Saved',
    sectionTitle: 'The jobs you set aside',
    sectionDesc: 'Most recent first, with the live listing where still available.',
    manageCta: 'Go to saved jobs →',
    applicationSectionLabel: '📝 Applications',
    applicationSectionTitle: 'Have you completed these applications?',
    applicationSectionDesc: 'You clicked “Apply”: check the employer’s site to see whether the process is finished.',
    applicationIntentNotice: 'This reminder records an “Apply” click; it does not assume that the application was completed.',
    applicationIntentBadge: 'To check',
    newBadge: '✨ NEW',
    expiredBadge: 'Listing expired',
    at: 'at',
    postedOn: 'Posted on',
    viewJob: 'View listing →',
    manageLink: 'Manage saved jobs in your account',
    recoTitle: '✨ You might also like',
    closer: "You're getting this because you saved at least one job. You can unsubscribe anytime.",
    intentCloser: 'You are also getting a reminder because you clicked “Apply”. You can unsubscribe anytime.',
    closerSign: 'See you next week. ☕',
    footerSentTo: (email) => `This email was sent to ${email} because you have at least one saved job on Frontaliere Ticino.`,
    unsubLine: 'Unsubscribe from this reminder (your other alerts stay untouched):',
    unsubLink: 'Unsubscribe from the weekly reminder',
    textViewAllLine: 'Manage saved jobs:',
    textUnsubLine: 'Unsubscribe from this reminder:',
  },
  de: {
    subject: (counts) => {
      const { savedCount = 0, intentCount = 0 } = normalizeDigestCounts(counts);
      return intentCount > 0
        ? (savedCount > 0
          ? '📌 Ihre gespeicherten Stellen und Bewerbungen zum Prüfen — wöchentliche Erinnerung'
          : '📝 Bewerbung schon abgeschlossen? — wöchentliche Erinnerung')
        : `📌 Ihre ${savedCount} gespeicherte${savedCount === 1 ? '' : 'n'} Stelle${savedCount === 1 ? '' : 'n'} — wöchentliche Erinnerung`;
    },
    preheader: 'Eine wöchentliche Übersicht Ihrer gemerkten Stellen.',
    heroTitle: 'Ihre gespeicherten Stellen',
    heroDesc: 'Wöchentliche Erinnerung — keine davon ist verloren.',
    sectionLabel: '📌 Gespeichert',
    sectionTitle: 'Die Stellen, die Sie sich gemerkt haben',
    sectionDesc: 'Neueste zuerst, mit dem noch aktiven Angebot, wo verfügbar.',
    manageCta: 'Zu den gespeicherten Stellen →',
    applicationSectionLabel: '📝 Bewerbungen',
    applicationSectionTitle: 'Haben Sie diese Bewerbungen schon abgeschlossen?',
    applicationSectionDesc: 'Sie haben auf „Bewerben“ geklickt: Prüfen Sie auf der Website des Arbeitgebers, ob der Vorgang abgeschlossen ist.',
    applicationIntentNotice: 'Diese Erinnerung registriert einen Klick auf „Bewerben“; sie setzt nicht voraus, dass die Bewerbung abgeschlossen wurde.',
    applicationIntentBadge: 'Zu prüfen',
    newBadge: '✨ NEU',
    expiredBadge: 'Angebot abgelaufen',
    at: 'bei',
    postedOn: 'Veröffentlicht am',
    viewJob: 'Angebot ansehen →',
    manageLink: 'Gespeicherte Stellen in Ihrem Konto verwalten',
    recoTitle: '✨ Das könnte Sie auch interessieren',
    closer: 'Sie erhalten diese E-Mail, weil Sie mindestens eine Stelle gespeichert haben. Sie können sich jederzeit abmelden.',
    intentCloser: 'Sie erhalten außerdem eine Erinnerung, weil Sie auf „Bewerben“ geklickt haben. Sie können sich jederzeit abmelden.',
    closerSign: 'Bis nächste Woche. ☕',
    footerSentTo: (email) => `Diese E-Mail wurde an ${email} gesendet, weil Sie mindestens eine Stelle auf Frontaliere Ticino gespeichert haben.`,
    unsubLine: 'Von dieser Erinnerung abmelden (Ihre anderen Alerts bleiben unberührt):',
    unsubLink: 'Von der wöchentlichen Erinnerung abmelden',
    textViewAllLine: 'Gespeicherte Stellen verwalten:',
    textUnsubLine: 'Von dieser Erinnerung abmelden:',
  },
  fr: {
    subject: (counts) => {
      const { savedCount = 0, intentCount = 0 } = normalizeDigestCounts(counts);
      return intentCount > 0
        ? (savedCount > 0
          ? '📌 Vos offres enregistrées et candidatures à vérifier — rappel hebdomadaire'
          : '📝 Candidature terminée ? — rappel hebdomadaire')
        : `📌 Vos ${savedCount} offre${savedCount === 1 ? '' : 's'} enregistrée${savedCount === 1 ? '' : 's'} — rappel hebdomadaire`;
    },
    preheader: 'Un récapitulatif hebdomadaire de ce que vous avez mis de côté.',
    heroTitle: 'Vos offres enregistrées',
    heroDesc: "Rappel hebdomadaire — aucune n'est perdue.",
    sectionLabel: '📌 Enregistrées',
    sectionTitle: 'Les offres que vous avez mises de côté',
    sectionDesc: "Les plus récentes d'abord, avec l'annonce encore active si disponible.",
    manageCta: 'Voir mes offres enregistrées →',
    applicationSectionLabel: '📝 Candidatures',
    applicationSectionTitle: 'Avez-vous terminé ces candidatures ?',
    applicationSectionDesc: 'Vous avez cliqué sur « Postuler » : vérifiez sur le site de l’employeur si la démarche est terminée.',
    applicationIntentNotice: 'Ce rappel enregistre un clic sur « Postuler » ; il ne suppose pas que la candidature est terminée.',
    applicationIntentBadge: 'À vérifier',
    newBadge: '✨ NOUVELLE',
    expiredBadge: 'Offre expirée',
    at: 'chez',
    postedOn: 'Publié le',
    viewJob: "Voir l'offre →",
    manageLink: 'Gérer vos offres enregistrées dans votre compte',
    recoTitle: '✨ Pourrait aussi vous intéresser',
    closer: 'Vous recevez cet e-mail car vous avez enregistré au moins une offre. Vous pouvez vous désabonner à tout moment.',
    intentCloser: 'Vous recevez aussi un rappel car vous avez cliqué sur « Postuler ». Vous pouvez vous désabonner à tout moment.',
    closerSign: 'À la semaine prochaine. ☕',
    footerSentTo: (email) => `Cet e-mail a été envoyé à ${email} car vous avez au moins une offre enregistrée sur Frontaliere Ticino.`,
    unsubLine: 'Se désabonner de ce rappel (vos autres alertes restent actives) :',
    unsubLink: 'Se désabonner du rappel hebdomadaire',
    textViewAllLine: 'Gérer les offres enregistrées :',
    textUnsubLine: 'Se désabonner de ce rappel :',
  },
};

function getStrings(locale) {
  return EMAIL_STRINGS[locale] || EMAIL_STRINGS.it;
}

// ── Email rendering ──────────────────────────────────────────────────────

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderJobCard(entry, locale, strings, options = {}) {
  const expired = options.expired === true;
  return renderSharedJobCard(entry, locale, strings, {
    ...options,
    expired,
    expiredUrl: options.expiredUrl || (expired ? legacyJobBoardUrl(locale) : null),
  });
}

// Structure aligned with buildAlertEmail in send-job-alerts.mjs: dark top
// bar, dark hero, white section header, white panel holding the (dark) job
// cards, revenue block, closer card, dark footer with the same social row +
// copyright line. One deliberate difference from job-alert: there is a
// single unsubscribe link (this channel has no "alerts" to unsubscribe from
// individually).
export function buildEmailHtml({ locale, s, savedEntries = [], applicationIntentEntries = [], recommendations = [], manageUrl, unsubUrl, email }) {
  const hasSaved = savedEntries.length > 0;
  const hasApplicationIntents = applicationIntentEntries.length > 0;
  const heroTitle = hasSaved ? s.heroTitle : s.applicationSectionTitle;
  const heroDesc = hasSaved ? s.heroDesc : s.applicationSectionDesc;
  const sectionLabel = hasSaved ? s.sectionLabel : s.applicationSectionLabel;
  const sectionTitle = hasSaved ? s.sectionTitle : s.applicationSectionTitle;
  const sectionDesc = hasSaved ? s.sectionDesc : s.applicationSectionDesc;
  const cardsHtml = savedEntries.map((e) => renderJobCard(e, locale, s, {
    expired: e.expired,
    expiredUrl: legacyJobBoardUrl(locale),
  })).join('');
  const applicationCardsHtml = applicationIntentEntries
    .map((e) => renderJobCard(e, locale, s, { expired: false, applicationIntent: true }))
    .join('');
  const recoHtml = recommendations.length
    ? `
    <tr><td style="padding:20px 0 8px;font-size:16px;font-weight:800;color:${BRAND_DARK};">${escapeHtml(s.recoTitle)}</td></tr>
    ${recommendations.map((e) => renderJobCard(e, locale, s, { expired: false })).join('')}`
    : '';
  const applicationSectionHtml = hasApplicationIntents
    ? `
        ${hasSaved ? `<tr><td style="padding:24px 0 8px;color:${BRAND_DARK};"><div style="font-size:11px;text-transform:uppercase;letter-spacing:2px;color:${BRAND_ORANGE};font-weight:700;margin:0 0 2px;">${escapeHtml(s.applicationSectionLabel)}</div><div style="font-size:16px;font-weight:800;">${escapeHtml(s.applicationSectionTitle)}</div></td></tr>` : ''}
        <tr><td style="padding:8px 0 10px;font-size:13px;color:${MUTED};line-height:1.5;">${escapeHtml(s.applicationIntentNotice)}</td></tr>
        ${applicationCardsHtml}`
    : '';
  const closer = hasSaved && hasApplicationIntents
    ? `${s.closer} ${s.intentCloser}`
    : hasApplicationIntents ? s.intentCloser : s.closer;
  const footerReason = hasApplicationIntents && !hasSaved
    ? s.intentCloser
    : s.footerSentTo(email);

  // Recommended (revenue) block — config-driven affiliate/sponsor slot
  // (#4450/#4449), same shared renderer as job-alert/newsletter/drip.
  // Placed after the job cards, same position as buildAlertEmail's job-alert
  // layout in send-job-alerts.mjs.
  const recommendedBlockHtml = renderRecommendedBlock({
    locale,
    interest: 'jobs',
    acquisitionSource: 'saved-jobs-digest',
    campaign: 'saved-jobs-digest',
  });

  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(heroTitle)} — Frontaliere Ticino</title>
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
  ${renderEmailPreview(s.preheader)}
  <table width="100%" cellpadding="0" cellspacing="0" style="background:${LIGHT_BG};">
    <tr><td align="center" style="padding:0;">
      <table class="outer-table" width="620" cellpadding="0" cellspacing="0" style="width:100%;max-width:620px;">

        <!-- Top bar -->
        <tr><td style="background:${BRAND_DARK};padding:14px 28px;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="font-size:15px;font-weight:800;color:${WHITE};letter-spacing:-0.3px;">
                <span style="color:${BRAND_ORANGE};">●</span> Frontaliere Ticino
              </td>
              <td align="right" style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1px;">
                <a target="_blank" rel="noopener noreferrer" href="${manageUrl}" style="color:${BRAND_ORANGE};text-decoration:none;">${escapeHtml(s.manageCta)}</a>
              </td>
            </tr>
          </table>
        </td></tr>

        <!-- Hero -->
        <tr><td style="background:${BRAND_DARK};padding:20px 28px 28px;" class="section-pad">
          <div style="font-size:22px;font-weight:800;color:${WHITE};margin:0;">${escapeHtml(heroTitle)}</div>
          <div style="font-size:13px;color:${MUTED_ON_DARK};margin-top:6px;">${escapeHtml(heroDesc)}</div>
        </td></tr>

        <!-- Section header -->
        <tr><td class="section-pad" style="background:${WHITE};padding:24px 28px 8px;">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:2px;color:${BRAND_ORANGE};font-weight:700;margin:0 0 2px;">${escapeHtml(sectionLabel)}</div>
          <div style="font-size:18px;font-weight:800;color:${BRAND_DARK};margin:0;">${escapeHtml(sectionTitle)}</div>
          <div style="font-size:13px;color:${MUTED};margin:4px 0 0;">${escapeHtml(sectionDesc)}</div>
        </td></tr>

        <!-- Job cards -->
        <tr><td class="section-pad" style="background:${WHITE};padding:8px 28px 20px;">
          <table width="100%" cellpadding="0" cellspacing="0">
            ${cardsHtml}
            ${recoHtml}
            ${applicationSectionHtml}
            <tr><td style="text-align:center;padding-top:14px;">
              <a target="_blank" rel="noopener noreferrer" href="${manageUrl}" style="display:inline-block;background:transparent;border:2px solid ${BRAND_ORANGE};color:${BRAND_ORANGE};font-weight:700;font-size:13px;text-decoration:none;padding:11px 28px;border-radius:8px;">${escapeHtml(s.manageCta)}</a>
            </td></tr>
          </table>
        </td></tr>

        ${recommendedBlockHtml}

        <!-- Closer -->
        <tr><td class="section-pad" style="background:${WHITE};padding:0 28px 20px;">
          <div style="background:${CARD_BG};border-radius:12px;padding:18px 20px;text-align:center;">
            <div style="font-size:14px;color:#334155;line-height:1.5;margin:0 0 8px;">${escapeHtml(closer)}</div>
            <div style="font-size:12px;color:${BRAND_ORANGE};font-weight:700;">${escapeHtml(s.closerSign)}</div>
          </div>
        </td></tr>

        ${renderEmailEngagementBanners({ locale })}

        <!-- Footer -->
        <tr><td style="background:${BRAND_DARK};padding:28px;text-align:center;">
          <div style="font-size:11px;color:${MUTED_ON_DARK};margin:0 0 14px;line-height:1.5;">
            ${escapeHtml(footerReason)}
          </div>
          <div style="font-size:12px;color:${MUTED_ON_DARK};margin:4px 0;">
            <a target="_blank" rel="noopener noreferrer" href="${manageUrl}" style="color:${BRAND_ORANGE};text-decoration:underline;font-weight:600;">${escapeHtml(s.manageLink)}</a>
          </div>
          <div style="font-size:12px;color:${MUTED_ON_DARK};margin:4px 0;">
            ${escapeHtml(s.unsubLine)} <a target="_blank" rel="noopener noreferrer" href="${unsubUrl}" style="color:${MUTED_ON_DARK};text-decoration:underline;">${escapeHtml(s.unsubLink)}</a>
          </div>
          <div style="font-size:12px;color:${MUTED_ON_DARK};margin-top:12px;">© ${new Date().getFullYear()} Frontaliere Ticino · 0% spam, 100% frontaliere</div>
          <div style="font-size:11px;color:${MUTED_ON_DARK};margin-top:6px;">${escapeHtml(dataControllerFooterLine(locale))}</div>
        </td></tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export function buildEmailText(options) {
  // Share the chosen sponsor and every card detail with the HTML alternative.
  return htmlToText(options.html ?? buildEmailHtml(options));
}

// ── Sending ───────────────────────────────────────────────────────────────

// Delivery record (#4862): mirrors send-job-alerts.mjs's persistJobAlertDelivery
// — this channel previously called sendEmailCascade with no onSent at all, so
// its sends never left a campaign_deliveries doc anywhere and were invisible to
// scripts/report-send-hour-impact.mjs's collectionGroup('campaign_deliveries')
// query. Written under users/{uid}/campaign_deliveries/{deliveryDocId} since
// uid (not email) is this channel's subscriber key (see makeUnsubscribeUrl).
async function persistSavedJobsDigestDelivery(db, { uid, email, campaignId }, sendResult) {
  if (!uid || !email || !campaignId) return;
  try {
    const deliveryDocId = buildDeliveryDocId(campaignId, email);
    await db.collection('users').doc(uid)
      .collection('campaign_deliveries').doc(deliveryDocId).set({
      email: email.toLowerCase().trim(),
      campaign_id: campaignId,
      status: 'sent',
      message_id: sendResult?.messageId || null,
      provider: sendResult?.provider || null,
      scheduled_for: sendResult?.scheduledFor ?? null,
      sent_at: new Date(),
    }, { merge: true });
  } catch (e) {
    console.warn('⚠️ Saved-jobs-digest delivery persist failed:', e?.message);
  }
}

/** Atomically reserve one uid/email/campaign tuple before any provider call. */
export async function claimSavedJobsDigestDelivery(db, { uid, email, campaignId }) {
  if (!uid || !email || !campaignId) return false;
  const deliveryDocId = buildDeliveryDocId(campaignId, email);
  const deliveryRef = db.collection('users').doc(uid)
    .collection('campaign_deliveries').doc(deliveryDocId);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(deliveryRef);
    const exists = typeof snapshot?.exists === 'function' ? snapshot.exists() : snapshot?.exists;
    if (exists) return false;

    transaction.create(deliveryRef, {
      email: email.toLowerCase().trim(),
      campaign_id: campaignId,
      status: 'sending',
      claimed_at: new Date(),
    });
    return true;
  });
}

/** Release a claim only after the provider reports a definite, non-ambiguous failure. */
async function releaseSavedJobsDigestDeliveryClaim(db, { uid, email, campaignId }) {
  const deliveryDocId = buildDeliveryDocId(campaignId, email);
  const deliveryRef = db.collection('users').doc(uid)
    .collection('campaign_deliveries').doc(deliveryDocId);

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(deliveryRef);
    const exists = typeof snapshot?.exists === 'function' ? snapshot.exists() : snapshot?.exists;
    if (!exists) return;
    if (snapshot.data?.()?.status === 'sending') transaction.delete(deliveryRef);
  });
}

export async function hasSavedJobsDigestDelivery(db, { uid, email, campaignId }) {
  const deliveryDocId = buildDeliveryDocId(campaignId, email);
  const snapshot = await db.collection('users').doc(uid)
    .collection('campaign_deliveries').doc(deliveryDocId).get();
  const exists = typeof snapshot?.exists === 'function' ? snapshot.exists() : snapshot?.exists;
  if (!exists) return false;
  const data = snapshot.data?.() || {};
  return data.sent_at != null
    || data.message_id != null
    || data.status === 'sent'
    || data.status === 'accepted';
}

/** One digest as a cascade item: subject, body and the unsubscribe headers, nothing sent yet. */
function buildDigestItem({ uid, email, locale, savedEntries, applicationIntentEntries, recommendations, campaignId, autologin = true }) {
  const s = getStrings(locale);
  const manageUrl = profileUrl(locale);
  const unsubUrl = makeUnsubscribeUrl(uid, email, locale);
  // Job cards, «manage» button and concierge banner: signed and attributed. The
  // unsubscribe link is outside the perimeter and stays as built.
  const html = signAutologinHrefs(
    buildEmailHtml({ locale, s, savedEntries, applicationIntentEntries, recommendations, manageUrl, unsubUrl, email }),
    email,
    { autologin, utmSource: 'saved_jobs_digest', utmCampaign: campaignId },
  );
  const text = buildEmailText({ html });
  const subject = s.subject({ savedCount: savedEntries.length, intentCount: applicationIntentEntries.length });
  return {
    subject,
    item: {
      payload: {
        from: FROM_EMAIL,
        to: [email],
        subject,
        html,
        text,
        tags: [
          { name: 'type', value: 'saved-jobs-digest' },
          { name: 'campaign_id', value: campaignId },
        ],
        headers: {
          'Feedback-ID': `saved-jobs-digest:${uid}:frontaliere-ticino`,
          'List-Unsubscribe': `<${unsubUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      },
      recipient: { email },
      meta: { type: 'saved-jobs-digest', uid, campaignId },
    },
  };
}

/**
 * ONE cascade for every digest of the run (perf-plan email senders, D2). It used to
 * be one `sendEmailCascade` call per user at concurrency 1 and the default 1 s
 * spacing: 467 s for 241 emails. Now the same throttle and concurrency as the job
 * alerts (scripts/lib/bulk-send-throttle.mjs), and the durable claim before the
 * provider is a micro-batched `WriteBatch.create` (scripts/lib/saved-jobs-digest-claim.mjs)
 * with the per-email transaction as fallback.
 *
 * The claim is released only on a DEFINITE failure that this run's claim owns, as
 * before; an ambiguous outcome, a cascade that throws, or a claim the run did not
 * make leaves it in place.
 *
 * @returns {Promise<{ sent: number, skipped: number }>}
 */
async function sendDigestBatch(db, items, { campaignId, metrics = savedJobsMetrics, sendEmailCascade = null } = {}) {
  if (items.length === 0) return { sent: 0, skipped: 0 };
  const cascade = sendEmailCascade || (await import('./lib/email-cascade.mjs')).sendEmailCascade;
  const claimer = createSavedJobsDigestClaimer({
    getDb: async () => db,
    campaignId,
    claimTransaction: (target) => claimSavedJobsDigestDelivery(db, target),
    metrics,
    warn: (line) => console.warn(line),
  });
  const result = await cascade(items, await bulkCascadeOptions({
    // The durable intent, before any provider request. `false` = already claimed.
    beforeProviderAttempt: async (item) => claimer.claim({ uid: item.meta.uid, email: item.recipient.email }),
    onSent: (item, sendResult) => persistSavedJobsDigestDelivery(db, { uid: item.meta.uid, email: item.recipient.email, campaignId }, sendResult),
  }));
  metrics.enter('persist');

  const sent = Array.isArray(result?.sent) ? result.sent.length : 0;
  const failures = Array.isArray(result?.failed) ? result.failed : [];
  for (const failure of failures) {
    if (failure?.ambiguousDelivery === true) continue;
    const uid = failure?.meta?.uid;
    const email = failure?.recipient?.email || failure?.payload?.to?.[0];
    // Only a claim this run made, and only when the failure is not the claim itself.
    if (!uid || !email || !claimer.owns({ uid, email }) || failure?.beforeProviderAttemptFailed) continue;
    try {
      await releaseSavedJobsDigestDeliveryClaim(db, { uid, email, campaignId });
      metrics.count('claimsReleased');
    } catch (error) {
      console.warn('⚠️ Saved-jobs-digest failed-send claim release failed:', error?.message);
    }
  }
  const skippedByClaim = items.length - sent - failures.length;
  metrics.set('emailsSent', sent);
  metrics.set('emailsFailed', failures.length);
  metrics.set('emailsSkippedClaimed', Math.max(0, skippedByClaim));
  return { sent, skipped: items.length - sent, failed: failures.length };
}

// ── Main ──────────────────────────────────────────────────────────────────

/**
 * A real send without the HMAC secret would carry the profile URL as its
 * "unsubscribe" link and List-Unsubscribe header: the one-click POST would
 * reach a page that cannot unsubscribe anyone. Refuse the run instead; the
 * workflow's failure step opens the issue.
 */
export function assertUnsubscribeSecret(dryRun = DRY_RUN, env = process.env) {
  if (dryRun || env.NEWSLETTER_SECRET) return;
  throw new Error('NEWSLETTER_SECRET is not set: refusing to send without a working one-click unsubscribe link');
}

async function main() {
  assertUnsubscribeSecret();
  const db = await getFirestoreAdmin();
  try {
    await installFirestoreOpCounterOnAdminSdk(savedJobsMetrics);
  } catch (error) {
    console.warn(`⚠️ Firestore op counter unavailable (metrics will lack read/write totals): ${String(error?.message || error).slice(0, 120)}`);
  }
  savedJobsMetrics.startMemorySampler();
  savedJobsMetrics.enter('load');
  const jobsById = loadJobsById();
  const allJobs = [...jobsById.values()];
  const recommendationFeatureCache = createApplicationIntentReminderFeatureCache();
  const nowMs = Date.now();
  // One campaignId per run (#4862) — all recipients of a given weekly send
  // share it, same convention as send-newsletter.mjs's weekly_{monday}.
  const campaignId = `saved-jobs-digest-${new Date(nowMs).toISOString().split('T')[0]}`;

  console.log('📌 Saved-jobs digest — querying saved jobs…');
  const [savedSnap, intentSnap] = await Promise.all([
    db.collectionGroup('savedJobs').get(),
    db.collectionGroup(APPLICATION_INTENT_COLLECTION).get(),
  ]);
  const savedDocs = savedSnap.docs || [];
  const intentDocs = intentSnap.docs || [];
  savedJobsMetrics.set('savedJobDocs', savedDocs.length);
  savedJobsMetrics.set('applicationIntentDocs', intentDocs.length);
  if (savedDocs.length === 0) {
    console.log('   No saved jobs found — nothing to send.');
    return;
  }

  const byUid = new Map();
  for (const docSnap of savedDocs) {
    const uid = docSnap.ref.parent.parent?.id;
    if (!uid) continue;
    if (!byUid.has(uid)) byUid.set(uid, []);
    byUid.get(uid).push({ id: docSnap.id, ...docSnap.data() });
  }
  const intentsByUid = new Map();
  for (const docSnap of intentDocs) {
    const uid = applicationIntentUid(docSnap);
    if (!uid) continue;
    if (!intentsByUid.has(uid)) intentsByUid.set(uid, []);
    intentsByUid.get(uid).push(docSnap);
  }

  console.log(`   ${byUid.size} user(s) with saved jobs`);

  let sentCount = 0;
  let skippedCount = 0;
  let anchorCount = 0;
  let markedCount = 0;
  // Digests built in the loop and sent by ONE cascade after it (perf-plan email senders, D2).
  const pendingDigests = [];
  savedJobsMetrics.enter('users');
  savedJobsMetrics.set('usersWithSavedJobs', byUid.size);

  for (const [uid, sources] of byUid) {
    const savedSourceEntries = sources;
    const intentSnapshots = intentsByUid.get(uid) || [];

    const userDoc = await db.collection('users').doc(uid).get();
    if (!userDoc.exists) {
      skippedCount++;
      continue;
    }
    const userData = userDoc.data() || {};
    const email = (userData.email || '').trim();
    const locale = userData.locale || 'it';

    if (!email) {
      skippedCount++;
      continue;
    }
    if (TARGET_EMAIL_RAW && email.toLowerCase() !== TARGET_EMAIL_RAW) {
      continue;
    }

    let accountDeleted = false;
    if (intentSnapshots.length > 0) {
      try {
        accountDeleted = await isApplicationIntentAccountDeleted(db, uid);
      } catch {
        // A failed deletion-boundary read must not turn into a reminder or
        // ranking signal. Skip this user's digest and continue the batch.
        skippedCount++;
        continue;
      }
    }
    const rankingIntentEntries = [];
    for (const snapshot of intentSnapshots) {
      const intent = snapshot.data() || {};
      const rankingAllowed = canUseApplicationIntentForRanking({
        profile: userData,
        intent,
        userId: uid,
        accountDeleted,
        now: nowMs,
      });
      if (!rankingAllowed) continue;
      const entry = buildApplicationIntentEntry(snapshot, jobsById, locale, nowMs);
      if (!entry) continue;
      rankingIntentEntries.push(entry);
    }
    const savedCardCandidates = savedSourceEntries.map((entry) => {
      const job = jobsById.get(entry.id);
      // Expired path: the job left data/jobs.json, so none of the card's
      // new fields (logo/location/date/sector) have a live source — only
      // `entry.category`, already persisted on the saved-job doc itself
      // (services/savedJobsService.ts), survives to feed the sector tag.
      if (!job) {
        return {
          ...entry,
          expired: true,
          url: null,
          company: entry.company,
          title: entry.title,
          canton: entry.canton,
          sector: entry.category,
        };
      }
      return {
        ...entry,
        expired: false,
        url: jobPageUrl(job, locale),
        title: jobTitle(job, locale),
        company: job.company || entry.company,
        canton: job.canton || entry.canton,
        location: job.location || job.addressLocality || null,
        postedDate: job.postedDate || null,
        sector: job.sector || job.category || entry.category || null,
        companyKey: job.companyKey || null,
        // Salary/contract/firstSeenAt (#6104): same badge fields as
        // send-job-alerts.mjs's jobCards — live-only, so only carried on
        // the non-expired path (a departed job has no current salary to
        // present as still valid).
        firstSeenAt: job.firstSeenAt || null,
        salaryMin: job.salaryMin ?? null,
        salaryMax: job.salaryMax ?? null,
        currency: job.currency || null,
        baseSalary: job.baseSalary || null,
        contract: job.contract || null,
      };
    });
    // Application-intent cards belong to the dedicated reminder flow. Passing
    // an empty second source keeps the old pure helper available to callers
    // while making the runtime separation explicit.
    const selected = mergeDigestEntries(savedCardCandidates, []);
    if (selected.savedEntries.length === 0) {
      skippedCount++;
      continue;
    }

    // This channel requires its own saved-jobs activation. An application
    // intent can improve recommendations, but must never activate this digest.
    const subscriberDoc = await db.collection('newsletter_subscribers').doc(email.toLowerCase()).get();
    let subscriberData = subscriberDoc.exists ? subscriberDoc.data() || {} : null;
    if (!subscriberData && savedJobsDigestChoice(userData.savedJobsDigest) === 'on') {
      // No central row: create the digest's own record (see the header), for
      // the verified Auth address only. An explicit stop or a digest never
      // turned on never gets here, so no record is created for them.
      let verifiedEmail = '';
      try {
        verifiedEmail = await verifiedEmailForUid(uid, userData);
      } catch {
        verifiedEmail = '';
      }
      if (!verifiedEmail) {
        skippedCount++;
        continue;
      }
      const activationSource = userData.savedJobsDigest?.activationSource || null;
      if (DRY_RUN) {
        subscriberData = buildSavedJobsDigestAnchor({ uid, email: verifiedEmail, activationSource });
      } else {
        subscriberData = await ensureSavedJobsDigestAnchor(db, { uid, email: verifiedEmail, activationSource });
      }
      anchorCount++;
    } else if (
      isUnmarkedSavedJobsDigestRecord(subscriberData)
      && savedJobsDigestChoice(userData.savedJobsDigest) === 'on'
    ) {
      // A row with no relationship that this digest is about to use: mark it
      // as the digest's record before the first send (see markSavedJobsDigestRecord).
      const activationSource = userData.savedJobsDigest?.activationSource || null;
      if (!DRY_RUN) {
        subscriberData = await markSavedJobsDigestRecord(db, { email: email.toLowerCase(), activationSource }) || subscriberData;
      }
      markedCount++;
    }
    if (!isSavedJobsDigestEligible(userData, subscriberData)) {
      skippedCount++;
      continue;
    }

    // "Potrebbero interessarti anche" — dominant category/canton from the
    const criteria = deriveSavedJobsAlertCriteria(
      [...savedCardCandidates, ...rankingIntentEntries]
        .map((e) => ({ category: e.category ?? null, canton: e.canton ?? null, savedAt: e.savedAt || e.intentAt || 0 })),
    );
    const savedIds = new Set([...savedCardCandidates, ...rankingIntentEntries].map((entry) => entry.id));
    const recommendations = [];
    const intentSourceJobs = rankingIntentEntries.map((entry) => entry.sourceJob).filter(Boolean);
    for (const job of rankSimilarApplicationJobs(intentSourceJobs, allJobs, {
      max: MAX_RECOMMENDATIONS,
      excludedJobIds: savedIds,
      featureCache: recommendationFeatureCache,
    })) {
      recommendations.push({
        id: job.id,
        title: jobTitle(job, locale),
        company: job.company,
        canton: job.canton,
        location: job.location || job.addressLocality || null,
        postedDate: job.postedDate || null,
        sector: job.sector || job.category || null,
        companyKey: job.companyKey || null,
        url: jobPageUrl(job, locale),
        firstSeenAt: job.firstSeenAt || null,
        salaryMin: job.salaryMin ?? null,
        salaryMax: job.salaryMax ?? null,
        currency: job.currency || null,
        baseSalary: job.baseSalary || null,
        contract: job.contract || null,
      });
    }
    if (criteria.category || criteria.cantonCode) {
      for (const job of jobsById.values()) {
        if (recommendations.length >= MAX_RECOMMENDATIONS) break;
        if (savedIds.has(job.id) || recommendations.some((entry) => entry.id === job.id)) continue;
        const categoryMatch = criteria.category ? job.category === criteria.category : true;
        const cantonMatch = criteria.cantonCode ? job.canton === criteria.cantonCode : true;
        if (categoryMatch && cantonMatch) {
          recommendations.push({
            id: job.id,
            title: jobTitle(job, locale),
            company: job.company,
            canton: job.canton,
            location: job.location || job.addressLocality || null,
            postedDate: job.postedDate || null,
            sector: job.sector || job.category || null,
            companyKey: job.companyKey || null,
            url: jobPageUrl(job, locale),
            firstSeenAt: job.firstSeenAt || null,
            salaryMin: job.salaryMin ?? null,
            salaryMax: job.salaryMax ?? null,
            currency: job.currency || null,
            baseSalary: job.baseSalary || null,
            contract: job.contract || null,
          });
        }
      }
    }

    console.log(`   ✉️  (${locale}) — ${selected.savedEntries.length} saved, ${recommendations.length} recommended`);
    const built = buildDigestItem({
      uid,
      email,
      locale,
      savedEntries: selected.savedEntries,
      applicationIntentEntries: [],
      recommendations,
      campaignId,
      autologin: subscriberData?.autologin_enabled !== false,
    });
    if (DRY_RUN) {
      console.log(`   📝 [dry-run] would send (${locale}) — subject: ${built.subject}`);
      sentCount++;
      continue;
    }
    // The claim is NOT taken here: it is the cascade's `beforeProviderAttempt`, so it
    // is durable right before the provider and a build error cannot leak one.
    pendingDigests.push(built.item);
  }

  if (pendingDigests.length > 0) {
    savedJobsMetrics.enter('send');
    savedJobsMetrics.set('emailsPlanned', pendingDigests.length);
    const outcome = await sendDigestBatch(db, pendingDigests, { campaignId });
    sentCount += outcome.sent;
    skippedCount += outcome.skipped;
  }

  console.log(`\n📊 Done — sent ${sentCount}, skipped ${skippedCount}${DRY_RUN ? ' (dry-run)' : ''}`);
  if (anchorCount > 0) {
    console.log(`   ⚓ digest-only record ${DRY_RUN ? 'would be created' : 'created or found'} for ${anchorCount} account(s) without a central row`);
  }
  if (markedCount > 0) {
    console.log(`   ⚓ digest marker ${DRY_RUN ? 'would be stamped' : 'stamped'} on ${markedCount} existing row(s) with no relationship`);
  }
}

/** `SAVEDJOBS_METRICS` line + Job Summary table. Never throws. */
export function emitSavedJobsMetrics({ metrics = savedJobsMetrics, log = console.log } = {}) {
  return emitSenderMetrics(metrics, {
    tag: 'SAVEDJOBS',
    date: new Date().toISOString().slice(0, 10),
    mode: DRY_RUN ? 'DRY RUN' : (TARGET_EMAIL_RAW ? 'TEST' : 'LIVE'),
    log,
  });
}

async function runMain() {
  try {
    await main();
  } finally {
    emitSavedJobsMetrics();
  }
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  runMain().catch((error) => {
    console.error('❌ send-saved-jobs-digest.mjs failed:', error);
    process.exitCode = 1;
  });
}

export {
  main,
  sendDigestBatch,
  buildDigestItem,
  jobPageUrl,
  makeUnsubscribeUrl,
  loadJobsById,
  renderJobCard,
  formatPostedDate,
  getStrings,
};
