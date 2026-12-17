/**
 * Owner-private cache of the CV-vs-posting fit verdict for the one-off assisted application.
 *
 * The checkout never waits for the AI: `checkAssistedApplicationFit` computes the verdict while the
 * offer is open and stores it here; the checkout only reads it. A verdict is reused for the same
 * user + posting + CV facts + prompt/eligibility version, and never stores `unverified`.
 *
 * Layout: `assisted_application_fit_checks/{uid}` holds the hourly analysis counter, and its
 * `verdicts/{postingHash}` documents the verdicts. Both carry `expires_at` (Firestore TTL) and are
 * deleted with the account (authAccountCleanup.js). Admin SDK only; no client rule grants access.
 */

import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { ASSISTED_FIT_CHECKS_COLLECTION, ASSISTED_FIT_VERDICTS_SUBCOLLECTION } from './assistedApplicationConstants.js';
import { CONCIERGE_ELIGIBILITY_VERSION, ELIGIBILITY_PROMPT_VERSION } from './applicationConciergeEligibility.js';

const FIT_CHECKS_COLLECTION = ASSISTED_FIT_CHECKS_COLLECTION;
const FIT_VERDICTS_SUBCOLLECTION = ASSISTED_FIT_VERDICTS_SUBCOLLECTION;
export const FIT_VERDICT_VERSION = 'assisted-fit-verdict-v1';
/** A verdict older than this is recomputed; the document itself lives a week longer (TTL). */
export const FIT_VERDICT_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
const FIT_RECORD_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
/** AI analyses per user and hour, as many as one concierge run may start (`analyses >= 20`). */
export const FIT_ANALYSES_PER_HOUR = 20;
const FIT_ANALYSIS_WINDOW_MS = 60 * 60 * 1000;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function boundedString(value, max) {
  const result = String(value ?? '').trim();
  return result && result.length <= max ? result : '';
}

export function publicFitGaps(gaps) {
  return (Array.isArray(gaps) ? gaps : []).slice(0, 3).map((gap) => ({
    requirement: boundedString(gap?.requirement, 200),
    quote: boundedString(gap?.quote, 300),
    status: boundedString(gap?.status, 20) || 'unknown',
  })).filter((gap) => gap.requirement || gap.quote);
}

/** Hash of the CV facts the check reads (the same ready projection as the preflight); '' when none. */
export function cvHashOf(record) {
  const profile = record?.status === 'ready' && record.profile?.extractedTextAvailable !== false ? record.profile : null;
  return profile ? sha256(JSON.stringify(profile)) : '';
}

function fingerprintOf(job, cvHash) {
  return sha256(JSON.stringify({
    version: FIT_VERDICT_VERSION,
    eligibility: CONCIERGE_ELIGIBILITY_VERSION,
    prompt: ELIGIBILITY_PROMPT_VERSION,
    job: [String(job.id), String(job.url)],
    cv: cvHash,
  }));
}

function verdictRef(firestore, userId, job) {
  return firestore.collection(FIT_CHECKS_COLLECTION).doc(userId)
    .collection(FIT_VERDICTS_SUBCOLLECTION).doc(sha256(`${job.id}\n${job.url}`));
}

/**
 * The stored verdict for this user, posting and current CV, or `verdict: null`. `cvHash` is the hash
 * of the CV read here, to be stored with a verdict computed right after.
 */
export async function readCachedFitVerdict({ db: firestore, userId, job, nowMs = Date.now() }) {
  const [profileSnapshot, verdictSnapshot] = await Promise.all([
    firestore.collection('user_cv_profiles').doc(userId).get(),
    verdictRef(firestore, userId, job).get(),
  ]);
  const cvHash = cvHashOf(profileSnapshot.exists ? profileSnapshot.data() || {} : null);
  if (!cvHash || !verdictSnapshot.exists) return { verdict: null, cvHash };
  const stored = verdictSnapshot.data() || {};
  const fresh = Number.isFinite(stored.checkedAtMs) && nowMs - stored.checkedAtMs < FIT_VERDICT_FRESH_MS
    && stored.checkedAtMs <= nowMs + 60_000;
  if (stored.userId !== userId || stored.fingerprint !== fingerprintOf(job, cvHash) || !fresh
    || !['compatible', 'incompatible'].includes(stored.status)) return { verdict: null, cvHash };
  return { verdict: { status: stored.status, gaps: publicFitGaps(stored.gaps) }, cvHash };
}

/** Keep a decisive verdict; `unverified` is retried, never cached. */
export async function storeFitVerdict({ db: firestore, userId, job, cvHash, status, gaps, nowMs = Date.now() }) {
  if (!cvHash || !['compatible', 'incompatible'].includes(status)) return false;
  await verdictRef(firestore, userId, job).set({
    userId,
    status,
    gaps: status === 'incompatible' ? publicFitGaps(gaps) : [],
    fingerprint: fingerprintOf(job, cvHash),
    checkedAtMs: nowMs,
    expires_at: new Date(nowMs + FIT_RECORD_RETENTION_MS),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return true;
}

/** Take one of the user's hourly AI analyses; false when the hour's allowance is used. */
export async function takeFitAnalysis({ db: firestore, userId, nowMs = Date.now() }) {
  const ref = firestore.collection(FIT_CHECKS_COLLECTION).doc(userId);
  return firestore.runTransaction(async (transaction) => {
    const current = (await transaction.get(ref)).data() || {};
    const windowOpen = Number.isFinite(current.windowStartMs) && nowMs - current.windowStartMs < FIT_ANALYSIS_WINDOW_MS
      && current.windowStartMs <= nowMs;
    const used = windowOpen ? Number(current.count) || 0 : 0;
    if (used >= FIT_ANALYSES_PER_HOUR) return false;
    transaction.set(ref, {
      userId,
      windowStartMs: windowOpen ? current.windowStartMs : nowMs,
      count: used + 1,
      expires_at: new Date(nowMs + FIT_RECORD_RETENTION_MS),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return true;
  });
}
