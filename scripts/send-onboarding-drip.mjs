#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
/**
 * send-onboarding-drip.mjs — post-signup onboarding drip runner (#4451).
 *
 * A once-a-day GitHub Actions job (send-onboarding-drip.yml) that walks the
 * due newsletter subscribers and sends the next due step of the 4-touch
 * onboarding sequence (day 0/3/7/14, see services/newsletter/onboardingDrip.mjs).
 *
 * State lives per-user on the newsletter_subscribers/{email} doc — drip_started_at,
 * drip_last_step, drip_last_sent_at, drip_segment, drip_completed — so there are
 * NO double sends: each run only sends step (drip_last_step + 1) and only once it
 * is due. Subscribers excluded via the canonical NEWSLETTER_EXCLUDED_STATUSES
 * (unsubscribed/inactive/bounced/complained/suppressed, see
 * services/emailSuppression.mjs) are skipped on `status` directly, not just the
 * isActive/active booleans. Registration terms establish the base
 * communications relationship; only suppression, recency and drip state remain
 * gates for this lifecycle channel.
 * Sends go through the shared email cascade (scripts/lib/email-cascade.mjs),
 * so provider daily caps (Mailjet 200/day, etc.) are respected exactly like the
 * weekly newsletter. Per-user scheduled-send integrates with #3798 (reuses
 * scripts/lib/send-schedule.mjs — not a second scheduler).
 *
 * Modes (mirrors send-newsletter.mjs — NEVER a real local blast):
 *   --dry-run (default)  scan + report what WOULD send, no provider call, no writes
 *   --test --target-email <addr>   send one sample step to one address, no state writes
 *   --send               real run: send due steps + persist state
 *   --max <n>            cap emails this run (default: no cap — only the cascade quota bounds it)
 *   --enroll-window-days <n>   only enroll subscribers confirmed within N days (default 4)
 *   --test-step <0-3>   which step to render in --test (default 0)
 *
 * Required env: GOOGLE_APPLICATION_CREDENTIALS / ADC, NEWSLETTER_SECRET (for
 * signed unsubscribe links), plus at least one email-provider key for --send/--test.
 */

import { subscriberFromFirestoreRow } from './lib/subscriberFromFirestoreRow.mjs';
import { inferInterest } from '../services/newsletter-segments.mjs';
import {
  buildDripEmail,
  resolveDripSegment,
  computeNextStep,
  dripStepDueAtMs,
  DRIP_STEP_COUNT,
} from '../services/newsletter/onboardingDrip.mjs';
import {
  generateAutologinCode,
  makeAuthenticatedUrl,
  makeOneClickUnsubscribeUrl,
  makePreferencesUrl,
  signAutologinHrefs,
} from '../services/newsletterUrls.mjs';
import { buildLifecycleEmailHeaders } from '../functions/src/lib/lifecycleEmailHeaders.js';
import {
  perUserSendTimeEnabled,
  resolveEffectivePreferredHour,
  computeScheduledSendAt,
} from './lib/send-schedule.mjs';
import { isNewsletterExcluded } from '../services/emailSuppression.mjs';
import { isNewsletterOptOutBinding } from '../services/newsletterOptOut.mjs';
import { getFirestoreDb } from './lib/firestore-admin.mjs';
import { loadOnboardingDripCandidates } from './lib/onboarding-drip-candidates.mjs';
import { createSenderMetrics, emitSenderMetrics } from './lib/sender-metrics.mjs';
import { installFirestoreOpCounterOnAdminSdk } from './lib/firestore-op-counter.mjs';
import { bulkCascadeOptions } from './lib/bulk-send-throttle.mjs';
import { createBatchedStateWriter } from './lib/batched-state-writes.mjs';
import { maskAddress } from './lib/suppressionDecay.mjs';

/**
 * Per-phase telemetry (perf-plan email senders, E3): one `DRIP_METRICS` line per run
 * plus a table in the Job Summary. The per-send state writes happen inside `send`
 * (they are the cascade's `onSent`), so their time and operations are part of it.
 */
export const DRIP_PHASES = Object.freeze(['load', 'queue', 'send']);
export const dripMetrics = createSenderMetrics({ tag: 'DRIP', phases: DRIP_PHASES });

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FROM_EMAIL = 'Frontaliere Ticino <newsletter@frontaliereticino.ch>';
const FROM_EMAIL = process.env.NEWSLETTER_FROM || DEFAULT_FROM_EMAIL;

// ── CLI args ─────────────────────────────────────────────────
const argv = process.argv.slice(2);
function flag(name) { return argv.includes(`--${name}`); }
function opt(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
}

const IS_SEND = flag('send');
const IS_TEST = flag('test');
const IS_DRY_RUN = !IS_SEND && !IS_TEST; // default
const TARGET_EMAIL = opt('target-email');
// No default cap: a fixed 200/run fell behind the ~250/day the signup rate
// generates and left 1.150 subscribers overdue (Oct 2026). The cascade quota
// is the only bound; whatever it cannot carry fails and is retried next run.
const MAX = Number(opt('max', '0')) > 0 ? Number(opt('max', '0')) : Infinity;
const ENROLL_WINDOW_DAYS = Number(opt('enroll-window-days', '4')) || 4;
const TEST_STEP = Math.max(0, Math.min(DRIP_STEP_COUNT - 1, Number(opt('test-step', '0')) || 0));

// ── Firebase Admin ───────────────────────────────────────────
let db;
let adminSdk;
async function initFirebase() {
  const { FieldValue, Timestamp } = await import('firebase-admin/firestore');
  adminSdk = { firestore: { FieldValue, Timestamp } };
  db = await getFirestoreDb();
}

function toDate(v) {
  if (!v) return null;
  if (typeof v.toDate === 'function') return v.toDate();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isUnsubscribedOrInactive(data) {
  if (!data) return true;
  // Canonical cross-sender exclusion set (services/emailSuppression.mjs):
  // unsubscribed/inactive + the address-level hard signals bounced/complained/
  // suppressed. Checked directly on `status` — not just isActive/active — so a
  // status left stale by a reactivation flow (e.g. scripts/mailtrap-suppression-retry.mjs
  // flips isActive/active back to true on retry) can never resume a drip whose
  // status hasn't actually cleared (#4679: onboarding drip kept retrying
  // already-suppressed addresses).
  if (isNewsletterExcluded(data.status)) return true;
  // BOTH spellings (#5673): the SPA "Disiscriviti" link wrote only
  // `unsubscribedAt` (camelCase) until #5673, and 458 documents measured on
  // 2026-08-12 still carry only that one. Reading the snake_case name alone
  // kept dripping onboarding mail at people who had opted out.
  //
  // Via the shared predicate since #5711, because the stamp is now append-only:
  // a re-subscription stamps `resubscribed_at` beside the opt-out instead of
  // deleting it, and it is the strictly-later of the two that decides.
  if (isNewsletterOptOutBinding(data)) return true;
  if (data.isActive === false) return true;
  if (data.active === false) return true;
  return false;
}

/**
 * Resolve the drip state for a subscriber doc, or null when they are not
 * eligible for a send this run (suppressed, too old, completed, or the
 * next step is not yet due). When eligible, returns the step to send.
 */
function resolveDueStep(data, now, enrollWindowMs) {
  if (isUnsubscribedOrInactive(data)) return null;
  if (data.drip_completed === true) return null;

  let startedAt = toDate(data.drip_started_at);
  let newlyEnrolled = false;
  if (!startedAt) {
    // Enrollment: only fresh signups (confirmed within the window) start the
    // drip — never back-blast the whole historical base on first deploy.
    //
    // Terms-based registrations receive a confirmed_at anchor from the central
    // upsert. Keep the timestamp requirement so an old/incomplete row cannot
    // accidentally start a historical drip.
    const confirmedAt = toDate(data.confirmed_at) || toDate(data.confirmedAt);
    if (!confirmedAt) return null;
    if (now.getTime() - confirmedAt.getTime() > enrollWindowMs) return null;
    startedAt = confirmedAt;
    newlyEnrolled = true;
  }

  const lastStep = Number.isInteger(data.drip_last_step) ? data.drip_last_step : -1;
  const lastSentAt = toDate(data.drip_last_sent_at);
  const nextStep = computeNextStep({
    startedAtMs: startedAt.getTime(),
    lastStep,
    nowMs: now.getTime(),
    lastSentAtMs: lastSentAt ? lastSentAt.getTime() : null,
  });
  if (nextStep == null) return null;

  return { step: nextStep, startedAt, newlyEnrolled, dueAtMs: dripStepDueAtMs(startedAt.getTime(), nextStep) };
}

// ── Build the queue of due drip emails ───────────────────────
export async function buildQueue(globalHour, now, firestoreDb = db) {
  // The scan already counts its own reads (billing-equivalent: documents returned,
  // minimum 1 per query). They used to be computed and thrown away (perf-plan
  // email senders, E3); now they are reported.
  const { docs, reads, queryCount } = await loadOnboardingDripCandidates(firestoreDb, {
    now,
    enrollWindowDays: ENROLL_WINDOW_DAYS,
  });
  dripMetrics.set('candidateDocs', docs.length);
  dripMetrics.set('candidateReads', reads ?? docs.length);
  dripMetrics.set('candidateQueries', queryCount ?? 0);
  console.log(`🔎 Candidate scan: ${docs.length} document(s), ${reads ?? docs.length} read(s), ${queryCount ?? '?'} queries`);
  const queue = [];
  for (const doc of docs) {
    if (doc.id === '_meta_') continue;
    const data = doc.data() || {};
    const due = resolveDueStep(data, now, ENROLL_WINDOW_DAYS * DAY_MS);
    if (!due) continue;

    const subscriber = subscriberFromFirestoreRow({ ...data, email: data.email || doc.id });
    if (!subscriber) continue;
    const locale = subscriber.locale || 'it';
    const interest = inferInterest(subscriber);
    const acquisitionSource = subscriber.source || subscriber.sourceComponent || subscriber.sourceChannel || null;

    const autologinCode = data.autologin_enabled !== false ? generateAutologinCode(subscriber.email) : null;
    const { subject, html: builtHtml, cardId } = buildDripEmail({
      step: due.step,
      locale,
      interest,
      acquisitionSource,
      signCtaUrl: (url) => makeAuthenticatedUrl(url, subscriber.email, {
        autologinCode,
        preserveExistingUtmMedium: true,
        sessionGated: 'onboarding primary button: the one action the email asks its own recipient to take',
      }),
      // Use the dedicated Cloud Function endpoint with its scoped email token:
      // the body footer must take the same primary path as the List-Unsubscribe
      // header, not an `ac`-only SPA path that the fallback-rate monitor grades
      // as `autologin_code` by construction.
      unsubscribeUrl: makeOneClickUnsubscribeUrl(subscriber.email),
      // #5684 — the drip footer carries the preference centre alongside the
      // one-way unsubscribe, same as the weekly newsletter and the job alerts.
      preferencesUrl: makePreferencesUrl(subscriber.email, locale, { fallbackUnsigned: true }),
    });
    // Preference centre and concierge banner; the unsubscribe link is never signed.
    const html = signAutologinHrefs(builtHtml, subscriber.email, {
      autologinCode,
      utmSource: 'newsletter',
      utmCampaign: 'drip',
    });

    // Per-user scheduled send (#3798): reuse the shared resolver, never a
    // second scheduler. Falls back to immediate send when disabled / no signal.
    let scheduledAt = null;
    if (perUserSendTimeEnabled()) {
      const eff = resolveEffectivePreferredHour({ subscriberDoc: data, globalHour });
      if (eff?.hourUtc != null) {
        scheduledAt = computeScheduledSendAt({ preferredHourUtc: eff.hourUtc, email: subscriber.email, now });
      }
    }

    queue.push({
      docRef: doc.ref,
      email: subscriber.email,
      step: due.step,
      cardId,
      startedAt: due.startedAt,
      newlyEnrolled: due.newlyEnrolled,
      dueAtMs: due.dueAtMs,
      segment: resolveDripSegment(interest),
      payload: {
        from: FROM_EMAIL,
        to: [subscriber.email],
        subject,
        html,
        ...(scheduledAt ? { scheduledAt } : {}),
        headers: buildLifecycleEmailHeaders({
          email: subscriber.email,
          campaignId: `onboarding_drip_step_${due.step}`,
          oneClickUnsubscribeUrl: makeOneClickUnsubscribeUrl(subscriber.email),
        }),
        tags: [
          { name: 'campaign_id', value: `onboarding_drip_step_${due.step}` },
          { name: 'type', value: 'lifecycle' },
          { name: 'locale', value: locale },
        ],
      },
      recipient: { email: subscriber.email },
      meta: { step: due.step, cardId },
    });
  }
  // Most overdue first. The collection reads in document-id (= email) order, so
  // whenever the quota cut the queue it was always the same end of the
  // alphabet that waited — 930 of 1.150 overdue subscribers, 26,6 days late.
  queue.sort((a, b) => a.dueAtMs - b.dueAtMs);
  return queue;
}

/**
 * The state writes of ONE confirmed send: the subscriber patch (`set` merge) and the
 * `onboarding_drip_sent` event. Same two writes as ever; the event document id is
 * generated up front so a retried write cannot create a second event.
 */
function buildSentWrites(item) {
  const patch = {
    drip_last_step: item.step,
    drip_segment: item.segment,
    drip_last_sent_at: adminSdk.firestore.FieldValue.serverTimestamp(),
    updated_at: adminSdk.firestore.FieldValue.serverTimestamp(),
  };
  if (item.newlyEnrolled) {
    patch.drip_started_at = adminSdk.firestore.Timestamp.fromDate(item.startedAt);
  }
  if (item.step >= DRIP_STEP_COUNT - 1) patch.drip_completed = true;
  return [
    { ref: item.docRef, data: patch, options: { merge: true } },
    {
      ref: item.docRef.collection('events').doc(),
      data: {
        email: item.email,
        event_type: 'onboarding_drip_sent',
        source_channel: 'onboarding_drip',
        meta: { step: item.step, card: item.cardId, segment: item.segment },
        timestamp: adminSdk.firestore.FieldValue.serverTimestamp(),
        occurred_at: new Date().toISOString(),
      },
    },
  ];
}

/**
 * Persist the state of one confirmed send NOW (the cascade's `onSent`), micro-batched
 * with the sends that confirm at the same time, with the single writes as fallback.
 * A crash after N confirmed sends leaves those N persisted, so the rerun does not
 * send them again (it used to lose the state of every send of the run).
 */
export async function persistSentNow(item, writer) {
  return writer.write(buildSentWrites(item));
}

// ── Modes ────────────────────────────────────────────────────
async function runTest() {
  if (!TARGET_EMAIL) {
    console.error('❌ --test requires --target-email <addr>');
    process.exit(1);
  }
  const { sendEmailCascade, logProviderSummary } = await import('./lib/email-cascade.mjs');
  const { subject, html, cardId } = buildDripEmail({
    step: TEST_STEP,
    locale: opt('locale', 'it'),
    interest: opt('interest', null),
    acquisitionSource: opt('acquisition-source', null),
    // Same builder as the production path above, so --test exercises the link
    // the recipient actually gets rather than a shape only this mode produces.
    unsubscribeUrl: makeOneClickUnsubscribeUrl(TARGET_EMAIL),
    preferencesUrl: makePreferencesUrl(TARGET_EMAIL, opt('locale', 'it'), { fallbackUnsigned: true }),
  });
  console.log(`🧪 Test drip: step ${TEST_STEP} (${cardId}) → ${maskAddress(TARGET_EMAIL)}`);
  const { sent, failed } = await sendEmailCascade([{
    payload: {
      from: FROM_EMAIL,
      to: [TARGET_EMAIL],
      subject: `[TEST] ${subject}`,
      html,
      tags: [{ name: 'campaign_id', value: `onboarding_drip_test_${TEST_STEP}` }, { name: 'type', value: 'lifecycle' }],
    },
    recipient: { email: TARGET_EMAIL },
    meta: {},
  }]);
  logProviderSummary();
  if (failed.length) {
    console.error('❌ Test send failed:', failed[0]?.error);
    process.exit(1);
  }
  console.log(`✅ Test drip sent to ${maskAddress(TARGET_EMAIL)} (messageId=${sent[0]?.messageId || 'n/a'})`);
}

async function runScan() {
  dripMetrics.enter('load');
  await initFirebase();
  try {
    await installFirestoreOpCounterOnAdminSdk(dripMetrics);
  } catch (error) {
    console.warn(`⚠️ Firestore op counter unavailable (metrics will lack read/write totals): ${String(error?.message || error).slice(0, 120)}`);
  }
  dripMetrics.startMemorySampler();
  const now = new Date();

  // Global preferred-hour fallback (#3798) persisted by send-newsletter.mjs.
  let globalHour = null;
  try {
    const meta = await db.collection('newsletter_subscribers').doc('_meta_').get();
    const h = meta.exists ? meta.data()?.global_preferred_send_hour_utc : null;
    globalHour = Number.isInteger(h) ? h : null;
  } catch { /* immediate send if unavailable */ }

  dripMetrics.enter('queue');
  const queue = await buildQueue(globalHour, now);
  dripMetrics.set('queueSize', queue.length);
  const byStep = queue.reduce((acc, q) => { acc[q.step] = (acc[q.step] || 0) + 1; return acc; }, {});
  console.log(`📊 Onboarding drip: ${queue.length} subscribers due (by step: ${JSON.stringify(byStep)})`);

  const capped = Number.isFinite(MAX) ? queue.slice(0, MAX) : queue;
  if (capped.length < queue.length) {
    console.log(`⏱️  Capped to ${capped.length}/${queue.length} this run (--max ${MAX}); the rest go next run.`);
  }

  if (capped.length === 0) {
    console.log('✅ Nothing due. Done.');
    return;
  }

  if (IS_DRY_RUN) {
    const first = capped[0];
    console.log('🧪 Dry-run: no provider call, no state written.');
    console.log(`  would send: ${capped.length}`);
    console.log(`  sample: step ${first.step} (${first.cardId}) → ${maskAddress(first.email)} | scheduledAt=${first.payload.scheduledAt || 'immediate'}`);
    return;
  }

  // ── Real send ──
  dripMetrics.enter('send');
  const { sendEmailCascade, logProviderSummary } = await import('./lib/email-cascade.mjs');
  const writer = createBatchedStateWriter({
    getDb: async () => db,
    metrics: dripMetrics,
    warn: (line) => console.warn(line),
  });
  let persisted = 0;
  // Same throttle and concurrency as the job alerts (scripts/lib/bulk-send-throttle.mjs):
  // the drip ran with the cascade defaults (concurrency 1, 1 s spacing).
  const { sent, failed } = await sendEmailCascade(capped, await bulkCascadeOptions({
    // The state of THIS send is durable before the worker takes the next one.
    onSent: async (item) => {
      await persistSentNow(item, writer);
      persisted += 1;
    },
  }));
  logProviderSummary();
  dripMetrics.set('emailsSent', sent.length);
  dripMetrics.set('emailsFailed', failed.length);
  dripMetrics.set('statePersisted', persisted);
  console.log(`✅ Onboarding drip: ${sent.length} sent, ${failed.length} failed, ${persisted} state-updated.`);
}

export function __setDripFirestoreForTest(fakeDb, fakeSdk) {
  db = fakeDb;
  adminSdk = fakeSdk;
}

async function main() {
  console.log(`📧 Onboarding drip runner — mode=${IS_SEND ? 'send' : IS_TEST ? 'test' : 'dry-run'} max=${MAX} enrollWindowDays=${ENROLL_WINDOW_DAYS}`);
  if (IS_TEST) return runTest();
  return runScan();
}

/** `DRIP_METRICS` line + Job Summary table. Never throws. */
export function emitDripMetrics({ metrics = dripMetrics, log = console.log } = {}) {
  return emitSenderMetrics(metrics, {
    tag: 'DRIP',
    date: new Date().toISOString().slice(0, 10),
    mode: IS_SEND ? 'LIVE' : IS_TEST ? 'TEST' : 'DRY RUN',
    log,
  });
}

async function runMain() {
  try {
    await main();
  } finally {
    emitDripMetrics();
  }
}

if (process.argv[1] && (() => {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})()) {
  runMain().catch((e) => {
    console.error('❌ Onboarding drip failed:', e?.stack || e?.message || e);
    process.exit(1);
  });
}
