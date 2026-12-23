#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * send-daily-brief.mjs — the daily "Bollettino del Frontaliere" email: the
 * SAME payload the corpus publishes as the day's edition
 * (`dist/api/daily-brief.json`, one dated article per day), sent to a
 * DEDUPLICATED union of the two subscriber collections.
 *
 * THE LIST IS ONE LIST, NOT TWO. `job_alert_subscribers` and
 * `newsletter_subscribers` are the same people almost entirely (measured
 * 2026-08: 6.854 of 6.864 job-alert addresses also sit in the newsletter
 * collection — summing the two overstates by ~45%). This script unions them
 * by lowercased email:
 *   - newsletter side: every registered row not excluded by its status or a
 *     recorded opt-out. Registration terms, not a second checkbox, establish
 *     the base relationship; no confirmation proof is required for delivery.
 *     A row with no relationship at all (profile-only sign-in document: no
 *     status, terms, consent or confirmation — hasSubscriptionBasis) is not
 *     on the newsletter side; an eligible job-alert membership remains its
 *     own basis on the other side.
 *   - job-alert side: root docs not excluded by isJobAlertExcluded().
 *   - anyone whose newsletter document records an explicit unsubscribe, hard
 *     address suppression or legacy global stop-all flag is OUT even if they
 *     sit in the job-alert collection (isCrossChannelStop,
 *     services/emailSuppression.mjs).
 *
 * WHAT THIS SCRIPT DELIBERATELY DOES NOT DO
 *   - No `last_sent_at` WRITE. The newsletter and job-alert senders exclude
 *     each other through that 36h cooldown; a daily channel that WROTE it
 *     would starve both (they would never fire again). It is READ, but only as
 *     a same-UTC-day calendar check (#5415 §3.3): those two channels reach a
 *     given person about once a week, so "not twice in one day" costs the
 *     brief roughly a day in seven, while a 36h cooldown would cost it every
 *     other day. Parallel channel, own cadence, own `daily_brief_*` fields.
 *   - No job cards → no canary surface. scripts/lib/canaryAd.mjs gates the
 *     broadcast of sponsored job ads; this email carries only aggregate
 *     counts, so there is nothing for the canary gate to gate.
 *   - No AI. The briefing paragraph is deterministic, from the day's numbers.
 *
 * CAPACITY. The union (~8.3k) exceeds the cascade's remaining daily quota on
 * most days. The send is capacity-aware: it takes min(recipients, available
 * quota − 10% buffer) and records progress in
 * newsletter_subscribers/_meta_/campaign_sends/{daily-brief-YYYY-MM-DD} (plus
 * `--2`, `--3`… chunks past 4k addresses — see scripts/lib/campaignResumeLog.mjs),
 * flushed DURING the run, so a same-day rerun RESUMES instead of double-sending
 * and a crash mid-run does not replay what it already delivered. The shortfall
 * is printed; growing provider quotas is an owner decision, not this script's.
 *
 * ORDERING. The edition must already be on the API surface (slugs.json knows
 * the id) so the email links a live page. On a real run a missing edition is
 * a hard refusal (exit 0, retry later); on --dry-run it degrades to a
 * placeholder URL so the recipient count can be measured before phase 4 goes
 * live.
 *
 * Env: GOOGLE_APPLICATION_CREDENTIALS, NEWSLETTER_SECRET (signed unsub URLs),
 *      ENABLE_DAILY_BRIEF ('true' to arm — the workflow sets it explicitly,
 *      same convention as ENABLE_JOB_ALERTS), TARGET_EMAIL (single-address
 *      test), TODAY_ISO (pin the day). Flags: --dry-run.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCrossChannelStop, isNewsletterExcluded, isJobAlertExcluded } from '../services/emailSuppression.mjs';
import { isNewsletterOptOutBinding } from '../services/newsletterOptOut.mjs';
import { hasSubscriptionBasis } from '../services/subscriberConsent.mjs';
import { sanitizeFirstName, nlNormLocale } from '../services/newsletter-template.mjs';
import { buildDailyBriefEmail, briefSections } from '../services/daily-brief-template.mjs';
import { makeOneClickUnsubscribeUrl, makePreferencesUrl } from '../services/newsletterUrls.mjs';
import { createResumeWriter, fetchAlreadySent, resumeChunkState } from './lib/campaignResumeLog.mjs';
import {
  blockedByAnotherChannelToday,
  engagedSinceLastSend,
  estimateDailyVolume,
  isDueToday,
  isOptOutLink,
  nextCadenceState,
  openedSinceLastSend,
  passesBlockGate,
} from './lib/dailyBriefCadence.mjs';
import { resolveEffectivePreferredHour, computeScheduledSendAt, perUserSendTimeEnabled, logScheduleDistribution } from './lib/send-schedule.mjs';
import { buildDeliveryDocId } from '../functions/src/lib/deliveryDocId.js';
import { ARTICLES_API_BASE as API_BASE } from './lib/articles-api-base.mjs';
import { getFirestoreDb } from './lib/firestore-admin.mjs';
import { maskAddress } from './lib/suppressionDecay.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OWNER_BLOCK_RELATIVE_PATH = 'data/daily-brief-owner-block.json';
const OWNER_BLOCK_PATH = path.join(ROOT, OWNER_BLOCK_RELATIVE_PATH);
const BASE_URL = 'https://frontaliereticino.ch';
const FROM_EMAIL = 'Frontaliere Ticino <alerts@frontaliereticino.ch>';
const DRY_RUN = process.argv.includes('--dry-run');
const QUOTA_BUFFER_RATIO = 0.1; // same 10% headroom as send-job-alerts.mjs
const LOCALES = ['it', 'en', 'de', 'fr'];
const DAILY_BRIEF_CAMPAIGN_PREFIX = 'daily-brief-';
const DAILY_BRIEF_CAMPAIGN_END = 'daily-brief.';

/** Localized blog hub paths — the same table pull-articles-api.mjs pins. */
const BLOG_HUB = {
  it: '/articoli-frontaliere/',
  en: '/en/cross-border-articles/',
  de: '/de/grenzgaenger-artikel/',
  fr: '/fr/articles-frontalier/',
};

const TARGET_EMAIL_RAW = (process.env.TARGET_EMAIL || '').trim().toLowerCase();

/**
 * The owner block is deliberately a tracked, fail-closed control plane. A
 * missing or malformed file must never turn an accidental deletion into a
 * broadcast; only dry-run is allowed to continue in that state.
 */
export function parseDailyBriefOwnerBlock(raw) {
  try {
    const block = JSON.parse(String(raw));
    if (block?.blocked === true) return { ...block, blocked: true, valid: true };
    if (block?.blocked === false) return { ...block, blocked: false, valid: true };
  } catch {
    // Fall through to the fail-closed result below.
  }
  return {
    blocked: true,
    valid: false,
    reason: `${OWNER_BLOCK_RELATIVE_PATH} mancante o non valido`,
  };
}

export function readDailyBriefOwnerBlock(blockPath = OWNER_BLOCK_PATH) {
  try {
    return parseDailyBriefOwnerBlock(fs.readFileSync(blockPath, 'utf8'));
  } catch {
    return {
      blocked: true,
      valid: false,
      reason: `${OWNER_BLOCK_RELATIVE_PATH} mancante o non leggibile`,
    };
  }
}

// ── Firebase Admin (lazy init, same pattern as send-saved-jobs-digest.mjs) ──

let _db = null;
export function __setFirestoreAdminForTest(fakeDb) {
  _db = fakeDb;
}
async function getFirestoreAdmin() {
  if (_db) return _db;
  _db = await getFirestoreDb();
  return _db;
}

// ── The day's payload, from the corpus API surface ─────────────────────────

async function fetchJson(name) {
  const res = await fetch(`${API_BASE}/${name}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`GET ${API_BASE}/${name} → HTTP ${res.status}`);
  return res.json();
}

/**
 * Fetch and validate the payload + the edition's per-locale URLs.
 * @returns {{ brief, editionUrls, refusal }} — refusal is a human reason when
 * the send must not happen (real mode); dry-run degrades URL-side refusals.
 */
export async function loadDayPayload(todayIso, { dryRun = false, fetchImpl = fetchJson } = {}) {
  const manifest = await fetchImpl('manifest.json');
  if (!Number.isFinite(manifest?.counts?.dailyBriefBlocks) || manifest.counts.dailyBriefBlocks < 2) {
    return { refusal: `manifest.counts.dailyBriefBlocks=${manifest?.counts?.dailyBriefBlocks ?? 'absent'} — no usable brief on the surface` };
  }
  const brief = await fetchImpl('daily-brief.json');
  if (brief?.dateIso !== todayIso) {
    return { refusal: `daily-brief.json is for ${brief?.dateIso}, today is ${todayIso} — stale` };
  }
  // Reconcile the refusal gate with what the template ACTUALLY renders (#5714
  // item 3). `brief.counts.availableBlocks` is a count the corpus publishes
  // ALONGSIDE `brief.blocks`, not derived FROM it by this repo — the two are
  // two independent computations that happen to agree today and are not
  // guaranteed to keep agreeing (a corpus-side counting bug, a block whose
  // `available` flag flips without the count following). Trusting the
  // payload's own number let the gate believe there was content when there
  // was not, which is the failure mode this reconciliation closes: the render
  // is asked directly, with briefSections() — the SAME function
  // daily-brief-template.mjs calls to decide what to print — instead of a
  // second opinion of it. Block inclusion does not vary by locale (the
  // `available` flags live on `brief.blocks.*`, not in the locale strings),
  // so any locale gives the same count; overwriting `brief.counts.availableBlocks`
  // here (rather than only checking it) means every downstream reader in this
  // file — applyCadence()'s passesBlockGate() included — sees the reconciled
  // number too, without a second call site to keep in sync.
  const renderedBlockCount = briefSections(brief, 'it').length;
  const claimedBlockCount = brief?.counts?.availableBlocks;
  if (Number.isFinite(claimedBlockCount) && claimedBlockCount !== renderedBlockCount) {
    console.warn(`⚠️ [daily-brief] counts.availableBlocks (${claimedBlockCount}) disagrees with the ${renderedBlockCount} block(s) briefSections() actually renders for ${todayIso} — using the render`);
  }
  if (brief && typeof brief === 'object') {
    brief.counts = { ...(brief.counts || {}), availableBlocks: renderedBlockCount };
  }
  if (!Number.isFinite(brief?.counts?.availableBlocks) || brief.counts.availableBlocks < 2) {
    return { refusal: `only ${brief?.counts?.availableBlocks ?? 0} available blocks actually render — too thin` };
  }
  const editionId = `bollettino-frontaliere-${todayIso}`;
  const slugs = await fetchImpl('slugs.json');
  const slugMap = slugs?.blog?.[editionId];
  if (!slugMap) {
    if (!dryRun) return { refusal: `edition ${editionId} not in slugs.json — not published yet, retry later` };
    console.warn(`⚠️ [dry-run] edition ${editionId} not on the surface yet — using placeholder URLs`);
  }
  const editionUrls = {};
  for (const locale of LOCALES) {
    const slug = slugMap?.[locale] || slugMap?.it || editionId;
    editionUrls[locale] = `${BASE_URL}${BLOG_HUB[locale]}${slug}/`;
  }
  return { brief, editionUrls, refusal: null };
}

// ── Recipients: the deduplicated union ─────────────────────────────────────

/**
 * Pure dedup: union the two collections' rows by lowercased email.
 * @param {Array<{email: string, status?: string, locale?: string, name?: string, doc?: object}>} newsletterRows
 * @param {Array<{email: string, status?: string, doc?: object}>} jobAlertRows
 * @returns {{ recipients: Array, stats: object }}
 */
export function dedupeRecipients(newsletterRows, jobAlertRows) {
  const byEmail = new Map();
  const stats = {
    newsletterSeen: newsletterRows.length,
    jobAlertSeen: jobAlertRows.length,
    newsletterRegistered: 0,
    newsletterExcluded: 0,
    excludedNoBasis: 0,
    jobAlertEligible: 0,
    jobAlertExcluded: 0,
    optOutWins: 0,
    union: 0,
    overlap: 0,
  };

  const norm = (e) => String(e || '').trim().toLowerCase();
  const nlByEmail = new Map();
  for (const row of newsletterRows) {
    const email = norm(row.email);
    if (!email || !email.includes('@')) continue;
    nlByEmail.set(email, row);
  }

  for (const [email, row] of nlByEmail) {
    const status = String(row.status || '').trim().toLowerCase();
    if (isNewsletterExcluded(status) || isNewsletterOptOutBinding(row.doc || row)) {
      stats.newsletterExcluded++;
      continue;
    }
    if (!hasSubscriptionBasis(row)) {
      stats.excludedNoBasis++;
      continue;
    }
    stats.newsletterRegistered++;
    byEmail.set(email, { email, locale: nlNormLocale(row.locale), name: row.name || null, source: 'newsletter', nlDoc: row.doc || null, jaDoc: null });
  }

  for (const row of jobAlertRows) {
    const email = norm(row.email);
    if (!email || !email.includes('@')) continue;
    const nlRow = nlByEmail.get(email);
    // An explicit unsubscribe, hard address suppression or legacy stop-all
    // action wins over job-alert membership. `nlRow` is null when no newsletter
    // document exists, and the cross-channel predicate reads that as no stop —
    // the job-alert membership remains its own basis.
    if (isCrossChannelStop(nlRow?.doc || nlRow)) {
      stats.optOutWins++;
      continue;
    }
    if (isJobAlertExcluded(row.status)) {
      stats.jobAlertExcluded++;
      continue;
    }
    stats.jobAlertEligible++;
    if (byEmail.has(email)) {
      stats.overlap++;
      byEmail.get(email).jaDoc = row.doc || null;
    } else {
      byEmail.set(email, {
        email,
        locale: nlNormLocale(nlRow?.locale || row.locale),
        name: nlRow?.name || null,
        source: 'job-alert',
        nlDoc: nlRow?.doc || null,
        jaDoc: row.doc || null,
      });
    }
  }

  // Deterministic order: newsletter members first, then job-alert-only;
  // alphabetical within each group — so a capacity cut is stable across
  // reruns and the resume set stays coherent.
  const recipients = [...byEmail.values()].sort((a, b) => {
    if (a.source !== b.source) return a.source === 'newsletter' ? -1 : 1;
    return a.email.localeCompare(b.email);
  });
  stats.union = recipients.length;
  return { recipients, stats };
}

async function fetchRecipients(db) {
  const nlSnap = await db.collection('newsletter_subscribers').get();
  const newsletterRows = [];
  for (const doc of nlSnap.docs) {
    if (doc.id === '_meta_') continue;
    const d = doc.data() || {};
    newsletterRows.push({
      email: d.email || doc.id,
      status: d.status,
      locale: d.language || d.locale || 'it',
      name: d.first_name || d.name || null,
      doc: d,
    });
  }

  // listDocuments, not .get(): job_alert_subscribers roots can be "virtual"
  // parents (only the alerts subcollection was ever written) and a collection
  // get() would silently miss them.
  const jaRefs = await db.collection('job_alert_subscribers').listDocuments();
  const jobAlertRows = [];
  for (let i = 0; i < jaRefs.length; i += 200) {
    const chunk = jaRefs.slice(i, i + 200);
    const snaps = await db.getAll(...chunk);
    for (const snap of snaps) {
      const d = snap.exists ? snap.data() || {} : {};
      jobAlertRows.push({ email: snap.ref.id, status: d.status, locale: d.language || d.locale || null, doc: d });
    }
  }
  return { newsletterRows, jobAlertRows };
}

// ── Campaign resume (same-day rerun must not double-send) ──────────────────

/**
 * The resume log lives in scripts/lib/campaignResumeLog.mjs, shared with the
 * weekly newsletter: both channels had grown their own copy of the same read /
 * arrayUnion / filter, and both copies carried the same two defects — one array
 * in one 1 MiB document, and marking only at the end of a run, so a crash
 * halfway through re-sent to everyone already served (#5415 §3.6).
 *
 * `emails` is this channel's field name in campaign documents already on disk;
 * the newsletter's is `sentEmails`. Unifying the spelling would orphan whatever
 * campaign is in flight when this ships.
 */
const RESUME_LOG = { campaignId: null, field: 'emails', ambiguousField: 'ambiguousEmails' };

async function persistDelivery(db, { email, campaignId }, sendResult) {
  try {
    const deliveryDocId = buildDeliveryDocId(campaignId, email);
    await db.collection('newsletter_subscribers').doc(email)
      .collection('campaign_deliveries').doc(deliveryDocId).set({
        email,
        campaign_id: campaignId,
        message_id: sendResult?.messageId || null,
        provider: sendResult?.provider || null,
        scheduled_for: sendResult?.scheduledFor ?? null,
        sent_at: new Date(),
      }, { merge: true });
  } catch (e) {
    console.warn('⚠️ daily-brief delivery persist failed:', e?.message);
  }
}

async function persistAmbiguousDelivery(db, { email, campaignId }, provider) {
  try {
    const deliveryDocId = buildDeliveryDocId(campaignId, email);
    await db.collection('newsletter_subscribers').doc(email)
      .collection('campaign_deliveries').doc(deliveryDocId).set({
        email,
        campaign_id: campaignId,
        message_id: null,
        provider: provider || null,
        delivery_status: 'unknown',
        attempted_at: new Date(),
      }, { merge: true });
  } catch (e) {
    console.warn('⚠️ daily-brief ambiguous delivery persist failed:', e?.message);
  }
}

// ── Email body ─────────────────────────────────────────────────────────────

/**
 * Build one recipient's bulletin.
 *
 * The dress lives in services/daily-brief-template.mjs and is the bulletin's
 * own, not the weekly newsletter's. Until #5415 this function called
 * `buildNewsletter()`, which parametrises none of its own chrome: recipients
 * got the weekly masthead, the weekly issue counter (identical on consecutive
 * days), "ecco cosa succede ai tuoi soldi QUESTA SETTIMANA" over daily numbers,
 * the weekly's hardcoded 2.8% / CHF 467 placeholder metrics, and a <title>
 * reading "Frontaliere Weekly". Only the subject differed.
 */
export function buildBriefEmail({ recipient, brief, editionUrls, editionTitles, cadenceDays }) {
  const locale = LOCALES.includes(recipient.locale) ? recipient.locale : 'it';
  const editionTitle = editionTitles?.[locale] || `Bollettino del frontaliere \u2013 ${brief.dateIso}`;
  // RFC 8058 target, not the SPA page: functions/src/lib/newsletterUrls.js
  // documents makeUnsubscribeUrl as "NOT a valid List-Unsubscribe header
  // target", and the brief was the one sender of the three still pointing at it.
  const unsubscribeUrl = makeOneClickUnsubscribeUrl(recipient.email);
  const preferencesUrl = makePreferencesUrl(recipient.email, locale);

  const { html, text } = buildDailyBriefEmail({
    locale,
    brief,
    editionUrl: editionUrls[locale],
    editionTitle,
    recipientName: sanitizeFirstName(recipient.name),
    cadenceDays,
    unsubscribeUrl,
    preferencesUrl,
  });

  return { subject: editionTitle, html, text, unsubscribeUrl, preferencesUrl, locale };
}

/**
 * The email headers, aligned with what send-newsletter.mjs already sends.
 *
 * The brief was the only one of the three senders whose `List-Unsubscribe`
 * pointed at `makeUnsubscribeUrl` — the SPA page that
 * functions/src/lib/newsletterUrls.js documents, in as many words, as "NOT a
 * valid List-Unsubscribe header target" (#5415 §2c). Gmail and Yahoo require
 * RFC 8058 one-click from bulk senders, and this channel's first mass send
 * would have been its first impression on both.
 */
export function buildBriefHeaders({ email, campaignId, unsubscribeUrl }) {
  const mailto = `mailto:alerts@frontaliereticino.ch`
    + `?subject=${encodeURIComponent('Unsubscribe Bollettino del Frontaliere')}`
    + `&body=${encodeURIComponent(`Please unsubscribe ${email} from the daily brief.`)}`;
  const emailKey = Buffer.from(String(email).toLowerCase()).toString('hex').slice(0, 24);
  return {
    'List-Unsubscribe': `<${unsubscribeUrl}>, <${mailto}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    'List-ID': 'Bollettino del Frontaliere <daily.frontaliereticino.ch>',
    'Feedback-ID': `daily-brief:${campaignId}:frontaliere-ticino`,
    'X-Entity-Ref-ID': `${campaignId}-${emailKey}`,
    'X-Campaign-Id': campaignId,
    'X-Auto-Response-Suppress': 'OOF, AutoReply',
  };
}

// ── Cadence ────────────────────────────────────────────────────────────────

/**
 * The fields the cadence engine reads for one recipient.
 *
 * The `daily_brief_*` state has one home — `newsletter_subscribers/{email}` —
 * but the engagement timestamps it seeds from are written by the webhooks onto
 * whichever collection the send went through, so the job-alert doc is the
 * fallback. Without it, the ~10 addresses that are job-alert-only would look
 * like people who have never engaged with anything and seed straight to weekly.
 */
export function cadenceStateOf(recipient) {
  const nl = recipient.nlDoc || {};
  const ja = recipient.jaDoc || {};
  return {
    daily_brief_tier: nl.daily_brief_tier,
    daily_brief_last_sent_at: nl.daily_brief_last_sent_at,
    daily_brief_sends_since_engagement: nl.daily_brief_sends_since_engagement,
    daily_brief_frequency_override: nl.daily_brief_frequency_override,
    daily_brief_last_send_provider: nl.daily_brief_last_send_provider,
    // The two-cron-slot guard for a send aimed at a later instant today (#5870
    // — isDueToday reads this to refuse the second slot a message the first
    // one already scheduled but the ESP has not delivered yet).
    daily_brief_scheduled_for: nl.daily_brief_scheduled_for ?? null,
    last_click_at: nl.last_click_at ?? ja.last_click_at ?? null,
    last_open_at: nl.last_open_at ?? ja.last_open_at ?? null,
    // The URL travels WITH the timestamp or the pair is useless: a bare
    // `last_click_at` cannot tell a read from an unsubscribe, and the cadence
    // engine promotes on it (#5674). Both halves come from the same document,
    // so the fallback to the job-alert doc has to move them together.
    last_clicked_url: nl.last_click_at != null
      ? (nl.last_clicked_url ?? null)
      : (ja.last_clicked_url ?? null),
    daily_brief_last_human_click_at: nl.daily_brief_last_human_click_at ?? null,
    // The ceiling the accepted formula sets (#5679). Absent on almost every
    // document until #5678 backfills it, and `consentCeilingDays` reads the
    // absence as weekly — so forwarding the field costs nothing and forwarding
    // `undefined` is what the tolerant default is for.
    consent_max_frequency_days: nl.consent_max_frequency_days ?? null,
  };
}

/**
 * Split the eligible union into "gets today's edition" and "does not, and why".
 *
 * Order matters and is load-bearing. The cadence gate runs BEFORE the capacity
 * cut, never after (#5415 §3.8): a recipient dropped for capacity has not been
 * sent an email they ignored, so counting that as a silent send would demote
 * people for our quota. It also means the cut now falls on a list that is
 * already ~40% smaller, which is what stops the alphabetical tail from starving.
 *
 * Pure — `nowMs`, `todayIso` and the click attribution come in as arguments.
 */
export function applyCadence(recipients, { brief, todayIso, nowMs, briefClickAtByEmail = null }) {
  const due = [];
  const stats = {
    evaluated: recipients.length,
    off: 0, notDue: 0, thinEdition: 0, crossChannel: 0,
    crossChannelBy: {}, tierPopulation: {}, dueByTier: {},
  };
  const availableBlocks = brief?.counts?.availableBlocks;

  for (const recipient of recipients) {
    const state = cadenceStateOf(recipient);
    const verdict = isDueToday(state, todayIso, nowMs);

    if (verdict.tierDays == null) { stats.off++; continue; }
    stats.tierPopulation[verdict.tierDays] = (stats.tierPopulation[verdict.tierDays] || 0) + 1;
    if (!verdict.due) { stats.notDue++; continue; }

    if (!passesBlockGate(availableBlocks, verdict.tierDays)) { stats.thinEdition++; continue; }

    const cross = blockedByAnotherChannelToday({ nlDoc: recipient.nlDoc, jaDoc: recipient.jaDoc, todayIso });
    if (cross.blocked) {
      stats.crossChannel++;
      stats.crossChannelBy[cross.channel] = (stats.crossChannelBy[cross.channel] || 0) + 1;
      continue;
    }

    stats.dueByTier[verdict.tierDays] = (stats.dueByTier[verdict.tierDays] || 0) + 1;
    due.push({
      ...recipient,
      cadence: verdict,
      state,
      engaged: engagedSinceLastSend({ sub: state, briefClickAtMs: briefClickAtByEmail?.get(recipient.email) ?? null }),
      opened: openedSinceLastSend(state),
    });
  }

  // Tier-first ordering so that, if capacity still bites, it bites the people
  // who asked for the least — not whoever sorts last alphabetically.
  due.sort((a, b) => a.cadence.tierDays - b.cadence.tierDays || a.email.localeCompare(b.email));
  return { due, stats };
}

/**
 * Clicks attributable to the BRIEF, not to the weekly (#5415 §3.2a): a
 * `clicked_at` on a `campaign_deliveries` doc whose `campaign_id` starts with
 * `daily-brief-`. Without that filter, a click on the weekly newsletter would
 * promote someone's BRIEF cadence.
 *
 * A collection-group composite query on `campaign_id` + `clicked_at` needs an
 * index that may not exist in this project. Rather than fail the send over
 * telemetry, this degrades to the subscriber-level `last_click_at` and says so
 * — the sender prints which mode it ran in.
 */
export async function fetchBriefClicks(db, sinceMs) {
  try {
    const snap = await db.collectionGroup('campaign_deliveries')
      .where('clicked_at', '>=', new Date(sinceMs))
      .where('campaign_id', '>=', DAILY_BRIEF_CAMPAIGN_PREFIX)
      .where('campaign_id', '<', DAILY_BRIEF_CAMPAIGN_END)
      .get();
    const byEmail = new Map();
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      if (!String(data.campaign_id || '').startsWith(DAILY_BRIEF_CAMPAIGN_PREFIX)) continue;
      const email = String(data.email || '').toLowerCase();
      const clickedAt = data.clicked_at?.toMillis?.() ?? new Date(data.clicked_at).getTime();
      if (!email || !Number.isFinite(clickedAt)) continue;
      // A click on the way out is not engagement (#5674). `clicked_at` and
      // `last_clicked_url` are written by the same webhook in the same update,
      // so the URL here describes the timestamp here — and letting it through
      // promotes, immediately, exactly the person who was trying to leave.
      if (isOptOutLink(data.last_clicked_url)) continue;
      // Four of the five providers write their events to a doc id that differs
      // from the send path's (scripts/report-send-hour-impact.mjs), so the same
      // click can appear twice: keep the latest, as newsletter-ab-data.mjs does.
      if (!byEmail.has(email) || byEmail.get(email) < clickedAt) byEmail.set(email, clickedAt);
    }
    return { byEmail, mode: 'brief-attributed' };
  } catch (error) {
    console.warn(
      `⚠️ brief click attribution unavailable (${error?.message}) — falling back to subscriber-level last_click_at.\n`
      + '   A click on the weekly will therefore count as engagement with the brief.\n'
      + '   To get the precise signal, add a collection-group composite index on campaign_deliveries.campaign_id + clicked_at.',
    );
    return { byEmail: null, mode: 'subscriber-level' };
  }
}

/** Persist the recipient's new cadence state next to their delivery record. */
async function persistCadence(db, { email, state, engaged, opened, provider, sentAtIso, scheduledFor = null }, { requireWrite = false } = {}) {
  try {
    await db.collection('newsletter_subscribers').doc(email).set(
      nextCadenceState({ sub: state, engaged, opened, sentAtIso, provider, scheduledFor }),
      { merge: true },
    );
  } catch (e) {
    console.warn('⚠️ daily-brief cadence persist failed:', e?.message);
    if (requireWrite) throw e;
  }
}

export function sentCountFromResult(result) {
  return Array.isArray(result?.sent)
    ? result.sent.filter((item) => item?.ack !== 'unidentifiable').length
    : 0;
}

export function writeSentOutput(sent, outputPath = process.env.GITHUB_OUTPUT) {
  if (!outputPath) return;
  const count = Number.isInteger(sent) && sent >= 0 ? sent : 0;
  fs.appendFileSync(outputPath, `sent=${count}\n`, 'utf8');
}


// ── Main ───────────────────────────────────────────────────────────────────

async function main() {
  const runState = { sent: 0 };
  try {
    return await runMain(runState);
  } finally {
    writeSentOutput(runState.sent);
  }
}

async function runMain(runState) {
  const ownerBlock = readDailyBriefOwnerBlock();
  if (!DRY_RUN && ownerBlock.blocked) {
    const reason = ownerBlock.reason || 'decisione owner registrata nel file di blocco';
    console.log(
      `🚫 [daily-brief] invio reale bloccato dal proprietario dal 25/10/2026: `
      + `${reason}${/[.!?]$/.test(reason) ? '' : '.'} `
      + 'Nessuna email inviata; solo il proprietario può sbloccare con istruzione esplicita.',
    );
    return;
  }
  if (!DRY_RUN && process.env.ENABLE_DAILY_BRIEF !== 'true') {
    console.log('🚫 ENABLE_DAILY_BRIEF is not "true" — refusing a real send (dry-run works without it).');
    return;
  }

  const todayIso = process.env.TODAY_ISO || new Date().toISOString().slice(0, 10);
  const campaignId = `daily-brief-${todayIso}`;
  console.log(`📮 Daily brief email — ${todayIso}, mode: ${DRY_RUN ? 'DRY RUN' : 'SEND'}`);

  const { brief, editionUrls, refusal } = await loadDayPayload(todayIso, { dryRun: DRY_RUN });
  if (refusal) {
    console.log(`🚫 no send today: ${refusal}`);
    return;
  }
  // The subject IS the edition title, per locale, from the API meta surface.
  const editionTitles = {};
  for (const locale of LOCALES) {
    try {
      const meta = await fetchJson(`meta-${locale}.json`);
      const t = meta?.[`blog.article.bollettino-frontaliere-${todayIso}.title`];
      if (t) editionTitles[locale] = t;
    } catch { /* fall back to the generic title in buildBriefEmail */ }
  }

  const db = await getFirestoreAdmin();
  const { newsletterRows, jobAlertRows } = await fetchRecipients(db);
  const { recipients, stats } = dedupeRecipients(newsletterRows, jobAlertRows);
  console.log(
    `👥 dedup: newsletter ${stats.newsletterSeen} (registered ${stats.newsletterRegistered}, excludedNoBasis ${stats.excludedNoBasis}) ∪ job-alert ${stats.jobAlertSeen} (eligible ${stats.jobAlertEligible})` +
    ` → UNION ${stats.union} (overlap ${stats.overlap}, opt-out wins ${stats.optOutWins})`,
  );

  const nowMs = Date.now();
  let pool = recipients;
  if (TARGET_EMAIL_RAW) {
    pool = pool.filter((r) => r.email === TARGET_EMAIL_RAW);
    console.log(`\u{1F3AF} TARGET_EMAIL \u2014 pool reduced to ${pool.length}`);
  }

  // Attribution first: the cadence gate below needs to know who clicked THIS
  // channel, not just who clicked something of ours.
  const { byEmail: briefClickAtByEmail, mode: attributionMode } = await fetchBriefClicks(db, nowMs - 30 * 24 * 60 * 60 * 1000);

  // Cadence BEFORE capacity (§3.8). A recipient cut for quota was never sent
  // anything to ignore, so the cut must not reach the demotion counters.
  const { due, stats: cadenceStats } = applyCadence(pool, { brief, todayIso, nowMs, briefClickAtByEmail });
  console.log(
    `\u{1F503} cadence (${attributionMode}): ${cadenceStats.evaluated} eligible \u2192 ${due.length} due today`
    + ` (not due ${cadenceStats.notDue}, channel off ${cadenceStats.off}, thin edition ${cadenceStats.thinEdition},`
    + ` already emailed today by another channel ${cadenceStats.crossChannel}${Object.keys(cadenceStats.crossChannelBy).length ? ` ${JSON.stringify(cadenceStats.crossChannelBy)}` : ''})`,
  );
  console.log(`   tier population: ${JSON.stringify(cadenceStats.tierPopulation)} \u2192 steady-state \u2248 ${estimateDailyVolume(cadenceStats.tierPopulation)}/day`);
  console.log(`   due by tier:     ${JSON.stringify(cadenceStats.dueByTier)}`);
  pool = due;

  RESUME_LOG.campaignId = campaignId;
  const { sent: alreadySent, ambiguous: alreadyAmbiguous, attempted, chunkSizes } = await fetchAlreadySent(db, RESUME_LOG);
  if (attempted.size > 0) {
    pool = pool.filter((r) => !attempted.has(r.email));
    console.log(`\u267B\uFE0F  resume: ${alreadySent.size} confirmed, ${alreadyAmbiguous.size} quarantined as unknown, ${pool.length} unattempted`);
  }

  const { getAvailableCascadeQuota, sendEmailCascade } = await import('./lib/email-cascade.mjs');
  const quota = await getAvailableCascadeQuota();
  const cap = Math.max(0, Math.floor(quota * (1 - QUOTA_BUFFER_RATIO)));
  const batch = pool.slice(0, cap);
  console.log(`\u{1F4E6} capacity: quota ${quota}, cap ${cap} \u2192 sending ${batch.length}/${pool.length}${pool.length > batch.length ? ` (${pool.length - batch.length} deferred to a rerun/tomorrow)` : ''}`);

  // Per-user preferred send hour (mailgun/maileroo/resend honor scheduledAt).
  const metaDoc = await db.collection('newsletter_subscribers').doc('_meta_').get();
  const globalHour = metaDoc.exists ? metaDoc.data()?.global_preferred_send_hour_utc ?? null : null;
  const scheduling = perUserSendTimeEnabled();

  const emails = batch.map((recipient) => {
    const built = buildBriefEmail({ recipient, brief, editionUrls, editionTitles, cadenceDays: recipient.cadence.tierDays });
    let scheduledAt = null;
    if (scheduling) {
      const { hourUtc } = resolveEffectivePreferredHour({
        subscriberDoc: recipient.nlDoc,
        fallbackDoc: recipient.jaDoc,
        globalHour,
      });
      if (hourUtc != null) {
        const iso = computeScheduledSendAt({ preferredHourUtc: hourUtc, email: recipient.email });
        // A daily edition must land on ITS day: computeScheduledSendAt rolls a
        // passed slot to tomorrow, which for this channel would deliver today's
        // numbers after tomorrow's edition. Passed slot → immediate instead.
        if (iso && iso.slice(0, 10) === todayIso) scheduledAt = iso;
      }
    }
    return {
      payload: {
        from: FROM_EMAIL,
        to: [recipient.email],
        subject: built.subject,
        html: built.html,
        text: built.text,
        ...(scheduledAt ? { scheduledAt } : {}),
        tags: [
          { name: 'type', value: 'daily-brief' },
          { name: 'campaign_id', value: campaignId },
        ],
        headers: buildBriefHeaders({ email: recipient.email, campaignId, unsubscribeUrl: built.unsubscribeUrl }),
      },
      recipient: { email: recipient.email, state: recipient.state, engaged: recipient.engaged, opened: recipient.opened, scheduledAt },
      meta: { type: 'daily-brief', campaignId, scheduledAt, tierDays: recipient.cadence.tierDays },
    };
  });

  if (DRY_RUN) {
    const byLocale = {};
    for (const r of batch) byLocale[r.locale] = (byLocale[r.locale] || 0) + 1;
    console.log('\u{1F4CA} [dry-run] recipients by locale:', byLocale);
    logScheduleDistribution(emails.map((e) => ({ scheduledAt: e.meta.scheduledAt })), { getScheduledAt: (i) => i.scheduledAt, indent: '   ' });
    if (emails[0]) {
      console.log(`\u{1F4DD} [dry-run] sample subject: ${emails[0].payload.subject}`);
      console.log(`\u{1F4DD} [dry-run] sample to: ${maskAddress(emails[0].payload.to[0])}, tier ${emails[0].meta.tierDays}d, scheduledAt: ${emails[0].meta.scheduledAt ?? 'immediate'}`);
      console.log(`\u{1F4DD} [dry-run] List-Unsubscribe: ${emails[0].payload.headers['List-Unsubscribe']}`);
    }
    const starved = cadenceStats.evaluated - cadenceStats.off - due.length;
    console.log(
      `\u2705 [dry-run] would send ${emails.length} emails (eligible ${stats.union}, due ${due.length}, capacity cap ${cap}).`
      + ` Deferred to a later day: ${starved}. Steady-state estimate ${estimateDailyVolume(cadenceStats.tierPopulation)}/day vs cap ${cap}.`
      + ' Nothing sent, nothing written.',
    );
    return;
  }

  // Flushed during the run rather than once at the end: a crash mid-run used to
  // leave the whole day unmarked, so the retry re-sent to everyone already
  // served (§3.6).
  const resume = createResumeWriter(db, RESUME_LOG, resumeChunkState(chunkSizes));

  const sentAtIso = new Date().toISOString();
  let result;
  try {
    result = await sendEmailCascade(emails, {
      concurrency: 3,
      onSent: async (item, sendResult) => {
        runState.sent += 1;
        const { email, state: recipientState, engaged, opened, scheduledAt } = item.recipient;
        await persistDelivery(db, { email, campaignId }, sendResult);
        await persistCadence(db, { email, state: recipientState, engaged, opened, provider: sendResult?.provider || null, sentAtIso, scheduledFor: scheduledAt });
        await resume.record(email);
      },
      onAmbiguous: async (item, error) => {
        const email = item.recipient.email;
        await resume.recordAmbiguous(email);
        await persistAmbiguousDelivery(db, { email, campaignId }, error.provider);
        // Conservatively apply the cadence hold for an unknown provider outcome:
        // a later daily edition should not immediately duplicate a message that
        // may already have reached this recipient.
        await persistCadence(db, {
          email,
          state: item.recipient.state,
          engaged: item.recipient.engaged,
          opened: item.recipient.opened,
          provider: error.provider || null,
          sentAtIso: new Date().toISOString(),
          scheduledFor: item.recipient.scheduledAt,
        }, { requireWrite: true });
      },
    });
  } finally {
    // An ambiguous-quarantine persistence failure makes the cascade throw
    // after in-flight sends settle; flush their confirmed resume marks first.
    await resume.flush();
  }
  runState.sent = sentCountFromResult(result);
  const ambiguousFailed = result.failed.filter((item) => item.ambiguousDelivery).length;
  const quarantinedUnknown = result.ambiguous.length + ambiguousFailed;
  const confirmedSent = sentCountFromResult(result);
  console.log(`\n📊 Done — confirmed sent ${confirmedSent}, quarantined unknown ${quarantinedUnknown}, other failed ${result.failed.length - ambiguousFailed}, resume-marked ${resume.count()}.`);
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((error) => {
    console.error('❌ send-daily-brief.mjs failed:', error);
    process.exitCode = 1;
  });
}

export { main };
