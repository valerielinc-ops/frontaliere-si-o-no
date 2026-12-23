#!/usr/bin/env node
import { htmlToText } from '../functions/src/lib/mimeMessage.js';
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

/**
 * send-newsletter.mjs — v2 (AI-powered personalized newsletter)
 *
 * Each subscriber receives a unique email with:
 *  - AI-generated personalized briefing (via Codex/multi-model chain)
 *  - Smart job matching (filtered by location/sector interests)
 *  - AI-generated subject line
 *  - Exchange rate card
 *  - Featured tool
 *  - Weekly fact
 *
 * All links are direct URLs (https://frontaliereticino.ch/...)
 * Autologin via Firebase generateSignInWithEmailLink() on each internal link.
 *
 * Usage:
 *   node scripts/send-newsletter.mjs --preview     # Output HTML to stdout
 *   node scripts/send-newsletter.mjs --dry-run --target-email email@example.com # Assemble only, no send
 *   node scripts/send-newsletter.mjs --test        # Send to admin email (with AI)
 *   node scripts/send-newsletter.mjs --send        # Send to all subscribers
 *   node scripts/send-newsletter.mjs --no-ai       # Skip AI generation (use fallbacks)
 *   node scripts/send-newsletter.mjs --digest-only # Only send to type='weekly_digest' subscribers
 *
 * Env vars (for --test/--send):
 *   RESEND_API_KEY, NEWSLETTER_SECRET, CODEX_AUTH_JSON or GH_MODELS_PAT,
 *   NEWSLETTER_EXPERIMENTAL_MODE=false, NEWSLETTER_ENABLE_SEND=true
 */

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNewsletter, nlNormLocale, directUrl } from '../services/newsletter-template.mjs';
import { matchJobsForSubscriber, prepareNewsletterJobContext, validateJobUrls, buildLocaleBriefingPrompt, buildLocaleNewsletterContentPrompt, buildSubjectVariantsPrompt, FALLBACK_SUBJECT, getFallbackBriefing, loadDashboardMetrics, isCompanyHubSlug } from '../services/newsletter-content.mjs';
import { selectFeaturedArticleId } from '../services/newsletter-article-rotation.mjs';
import { inferInterest } from '../services/newsletter-segments.mjs';
import { getVariantFallback, listVariantIds, DEFAULT_EPSILON } from '../services/newsletter-subject-variants.mjs';
import { assignSubjectVariant } from '../services/newsletter-subject-assign.mjs';
import { pickWinner, resolveWinnersByProvider } from '../services/newsletter-ab-stats.mjs';
import { previousCampaignIds, weeklyCampaignId } from './lib/newsletter-ab-data.mjs';
import {
  attachApplicationIntentPersonalization,
  loadJobAlertsForSubscribers,
  loadPooledCampaignVariantTotals,
} from './lib/newsletter-send-inputs.mjs';
import {
  JOB_ALERT_COOLDOWN_MS as JOB_ALERT_COOLDOWN_DEFAULT_MS,
  JOB_ALERT_COOLDOWN_MAX_DEFER_DAYS,
  jobAlertCooldownApplies,
  loadRecentJobAlertCooldownEmails,
} from './lib/newsletterJobAlertCooldown.mjs';
import { createResumeWriter, fetchAlreadySent as fetchCampaignAlreadySent, resumeChunkState } from './lib/campaignResumeLog.mjs';
import { getFirestoreDb } from './lib/firestore-admin.mjs';
import { createNewsletterBookkeeper, resolveBatchBookkeepingMode } from './lib/newsletter-batch-bookkeeping.mjs';
import {
  compareAudiences,
  loadFrozenAudience,
  resolveAudienceScanMode,
  resolveFrozenAudienceDocs,
  saveFrozenAudience,
} from './lib/newsletter-audience-freeze.mjs';
import { buildDeliveryDocId } from '../functions/src/lib/deliveryDocId.js';
import {
  assignJobRankingVariant,
  buildJobEmailDeliveryId,
  rankEmailJobs,
  rankingNeedsAffinityProfile,
  rankingReorders,
  readJobEmailRankingConfig,
  stableJobId,
} from '../functions/src/lib/jobEmailRanking.js';
import { appendJobRankingParams, NEWSLETTER_JOB_LIMIT } from '../functions/src/lib/jobEmailRankingLinks.js';
import {
  buildRankingJobsManifest,
  recordJobEmailImpressions,
  resolveRankingImpressionsMode,
} from '../functions/src/lib/jobEmailRankingStore.js';
import { affinityRankingContext } from '../functions/src/lib/jobEmailAffinity.js';
import { loadJobEmailAffinityProfiles } from '../functions/src/lib/jobEmailAffinityStore.js';
import { buildEngagementScoreUpdate } from '../functions/src/lib/engagementScore.js';
import { prioritizeSubscribers } from '../services/newsletter-priority.mjs';
import { NEWSLETTER_EXCLUDED_STATUSES, isCrossChannelStop } from '../services/emailSuppression.mjs';
import { isNewsletterOptOutBinding } from '../services/newsletterOptOut.mjs';
import { hasSubscriptionBasis } from '../services/subscriberConsent.mjs';
import { makeUnsubscribeUrl, makeResubscribeUrl, makeOneClickUnsubscribeUrl, generateAutologinCode, makePreferencesUrl, makeAuthenticatedUrl, isOwnRewritableHref } from '../services/newsletterUrls.mjs';
import { auditEmailLinksStatic } from './lib/email-link-audit.mjs';
import { filterFixtureJobs } from './lib/fixture-data-filter.mjs';
import { isOwnerEmail, isCanaryJob } from './lib/canaryAd.mjs';
import { getCascadeDailyCapacity, finiteDailyLimit, PROVIDERS as EMAIL_PROVIDERS } from './lib/email-cascade.mjs';
import { normalizeEmailAddress } from './lib/parseEmailField.mjs';
import { subscriberFromFirestoreRow } from './lib/subscriberFromFirestoreRow.mjs';
import { JOB_BOARD_SECTION_RX, JOB_BOARD_SECTION_PREFIX_SOURCE } from './lib/jobBoardSections.mjs';
import { computeScheduledSendAt, resolveEffectivePreferredHour, computeGlobalPreferredHour, perUserSendTimeEnabled, logScheduleDistribution } from './lib/send-schedule.mjs';
// localePathPrefix aliased to the `localePrefix` name this script has always
// used for its locale-aware URL construction (tests/newsletter-locale-urls.test.ts
// guards its presence here) — the implementation is the canonical shared helper.
import { localePathPrefix as localePrefix, loadBlogMeta, localizeArticle } from './lib/articleContent.mjs';
import { resolveNewsletterArticle } from './lib/newsletter-article-selection.mjs';
import {
  alignDiscoveryIndexWithSitePull,
  checkDiscoveryArticleRoute,
  chooseDiscoveryArticle,
  freezeCampaignDiscoverySelection,
  loadDiscoveryArticleIndex,
  loadOptionalDiscoveryArticleIndexFromHttp,
  nonPersistedDiscoverySelection,
  omitDuplicateDiscoveryArticle,
} from './lib/newsletter-discovery-selection.mjs';
import { readSliceDirectory } from './lib/crawler-slice-files.mjs';
import { excludeHeldFromPublication } from './lib/translation-publication-hold.mjs';
import { intFromEnv } from './lib/int-from-env.mjs';
import { createSenderMetrics, emitSenderMetrics } from './lib/sender-metrics.mjs';
import {
  getFeaturedToolForLocale as getFeaturedToolForLocaleAt,
  getWeeklyFact,
  loadExchangeFacts,
} from './lib/newsletter-weekly-facts.mjs';
import { loadResumeReceipts, resolveResumeReceiptScan } from './lib/newsletter-resume-receipts.mjs';
import { installFirestoreOpCounterOnAdminSdk } from './lib/firestore-op-counter.mjs';
import {
  createCampaignContentProvider,
  resolveFreezeMode,
  resolveRateThresholdPct,
} from './lib/newsletter-campaign-content.mjs';
import { maskAddress } from './lib/suppressionDecay.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const QA_DIR = path.resolve(ROOT, 'docs', 'newsletter-qa');
const BASE_URL = 'https://frontaliereticino.ch';
const ADMIN_EMAIL = process.env.NEWSLETTER_ADMIN_EMAIL || 'valerielinc@gmail.com';
const DEFAULT_FROM_EMAIL = 'Frontaliere Ticino <newsletter@frontaliereticino.ch>';
const NEWSLETTER_UNSUBSCRIBE_LABEL = 'Weekly Brief';
const FROM_EMAIL = process.env.NEWSLETTER_FROM || DEFAULT_FROM_EMAIL;
const EXPERIMENTAL_MODE = process.env.NEWSLETTER_EXPERIMENTAL_MODE !== 'false';
const SEND_ENABLED = process.env.NEWSLETTER_ENABLE_SEND === 'true';
const AI_CONCURRENCY = 5; // Max parallel AI calls
// Wall-clock budget for each AI phase (briefings, then subjects). The send
// happens only after both phases, so an unbounded AI phase can take the whole
// campaign down with it (run 36407582573: 2016 cohorts, still in Phase 2 when
// the 6h job timeout cancelled it, nothing sent). Past the deadline callLLM
// stops walking the chain and the Codex broker drops the queued request; the
// caller falls back to the static template, which the send then uses.
export const AI_PHASE_BUDGET_MS = 30 * 60_000;

// ── Email provider selection ──
// cascade = multi-provider free tier cascade (default)
// mailgun/mailjet/mailtrap/cloudflare/resend = force a specific cascade provider
// resend forced-mode (2026-07-16) now routes through sendEmailCascade like every
// other single-provider mode, instead of its own raw-fetch /emails/batch path —
// that legacy path bypassed the cascade's dynamic-cap/cooldown/quota-sync
// machinery entirely (sibling-pattern sweep, same class of bug as the direct
// Resend bypasses fixed elsewhere in this task).
// maileroo is intentionally excluded from force-select (#3135 item 1): the
// manual override let an operator bypass the cascade's quota/rotation to
// push all mail through a single provider on demand. Maileroo still runs as
// an automatic cascade rotation tier (see PROVIDERS in lib/email-cascade.mjs)
// — that role is separate and DKIM/DMARC-aligned as of #3154.
const EMAIL_PROVIDER = process.env.EMAIL_PROVIDER || 'cascade';
const SINGLE_PROVIDERS = ['mailgun', 'mailjet', 'mailtrap', 'cloudflare', 'resend'];
const IS_SINGLE_PROVIDER = SINGLE_PROVIDERS.includes(EMAIL_PROVIDER);
// The per-run cap tracks the FULL cascade capacity — the sum of every configured
// provider's daily limit (getCascadeDailyCapacity, single source of truth in
// email-cascade.mjs, PROVIDERS array). Adding/removing a provider or changing a
// limit auto-updates this cap — see PROVIDERS in email-cascade.mjs for current
// per-provider numbers instead of a second hardcoded total here that would drift.
// resend-only legacy mode stays at resend's own dailyLimit (also derived, not hardcoded).
// The weekly campaign (campaignId=weekly_{monday}) resumes across daily cron runs and must clear
// the full active list (~2.5k) before Monday's campaign-ID rollover strands the unsent tail.
// On healthy days the old 350 cap was the binding limit: 2026-05-26 and 05-27 both hit 350 with
// mailjet delivering 149-200 and thousands still pending. Deriving from providers lets each day
// clear up to the real ceiling instead of an unused-capacity static number.
// CAVEAT: on days a provider is down (mailjet "fetch failed" on 05-28..30; 05-29 delivered only
// 98/350) provider reliability — not this cap — is the binding constraint, and the cap is moot.
const DAILY_SEND_LIMIT = EMAIL_PROVIDER === 'resend'
  ? finiteDailyLimit(EMAIL_PROVIDERS.find(p => p.id === 'resend'))
  : getCascadeDailyCapacity();
const JOB_EMAIL_RANKING_CONFIG = readJobEmailRankingConfig();
// Quali impression di ranking scrive un invio (perf-plan email senders, C2):
// `full` (stats + eventi + manifest) oppure `manifest` (solo
// job_email_ranking_deliveries, l'unico input di build-job-email-affinity.mjs).
// `auto` sceglie `full` solo con un braccio di ranking non-control attivo. Stesso
// parametro RC della jobalert: JOB_EMAIL_RANKING_IMPRESSIONS_MODE.
export const JOB_EMAIL_RANKING_IMPRESSIONS_MODE = resolveRankingImpressionsMode({
  requested: process.env.JOB_EMAIL_RANKING_IMPRESSIONS_MODE,
  config: JOB_EMAIL_RANKING_CONFIG,
});
const JOB_EMAIL_RANKING_RUN_ID = process.env.GITHUB_RUN_ID
  || process.env.RUN_ID
  || `${process.pid}_${Date.now()}`;

export { NEWSLETTER_JOB_LIMIT };

/**
 * Per-phase telemetry (perf-plan email senders, C8): one `NEWSLETTER_METRICS` line
 * per run plus a table in the Job Summary. `assemble` (Phases 4-5, CPU only) is
 * kept apart from `send` so the provider time is not diluted by template work.
 */
export const NEWSLETTER_PHASES = Object.freeze([
  'resume', 'audience', 'alerts', 'matching', 'ai', 'assemble', 'send', 'post',
]);
export const newsletterMetrics = createSenderMetrics({ tag: 'NEWSLETTER', phases: NEWSLETTER_PHASES });

// A treatment that actually reorders picks its four cards among the same twelve
// relevant candidates the retired CTR treatment had; control keeps the
// historical top four. An affinity recipient without a valid profile, who
// opposed personalization, or with weight 0 gets the control pool.
export const NEWSLETTER_AFFINITY_CANDIDATE_LIMIT = 12;

export function getNewsletterCandidateLimit(rankingVariant, { affinityScorer = null, config = JOB_EMAIL_RANKING_CONFIG } = {}) {
  return rankingReorders({ variant: rankingVariant, affinityScorer, config })
    ? NEWSLETTER_AFFINITY_CANDIDATE_LIMIT
    : NEWSLETTER_JOB_LIMIT;
}

export function rankNewsletterJobs(jobs, options = {}) {
  return rankEmailJobs(jobs, { ...options, limit: NEWSLETTER_JOB_LIMIT });
}

/**
 * Run async tasks with bounded concurrency.
 * @param {Array} items
 * @param {(item: any) => Promise<any>} fn
 * @param {number} concurrency
 * @returns {Promise<any[]>}
 */
async function pMap(items, fn, concurrency = AI_CONCURRENCY) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/**
 * Compute a stable hash for a set of matched job slugs to identify cohorts.
 */
function jobSetHash(matchedJobs) {
  const slugs = matchedJobs.map(j => j.url || j.title).sort().join('|');
  return createHash('sha256').update(slugs).digest('hex').slice(0, 16);
}

function readArgValue(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return '';
  return String(process.argv[index + 1] || '').trim();
}

function normalizeEmail(raw) {
  // Strip any "Name <addr>" display wrapper so To:/unsubscribe/doc-lookups
  // always get the bare lowercased address (see parseEmailField).
  return normalizeEmailAddress(raw);
}

function hashEmail(email) {
  return Buffer.from(normalizeEmail(email)).toString('hex').slice(0, 24);
}

function slugifyHeaderValue(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'frontaliere-ticino';
}

// ─── Firebase Admin ─────────────────────────────────────────

let db;
let firestoreFieldValue;

/** Test seam: inject a fake Firestore for the exported claim/persist helpers. */
export function __setNewsletterDbForTest(fakeDb) {
  db = fakeDb;
}

// Batch bookkeeping of the send phase (perf-plan email senders, point 3): installed by
// main() in `send` mode when NEWSLETTER_BATCH_BOOKKEEPING is `on`, `null` otherwise
// (every path then keeps the per-email transactions). Snapshots of the subscriber
// documents come from the audience scan: they are the state the batch precondition
// protects when it writes the send counter and the derived engagement score.
let activeBookkeeper = null;
const subscriberSnapshots = new Map();

/** Test seam: the FieldValue sentinels (increment, serverTimestamp) of the injected fake Firestore. */
export function __setNewsletterFieldValueForTest(fieldValue) {
  firestoreFieldValue = fieldValue;
}

/** Test seam: install (or clear with `null`) the bookkeeper used by persistDelivery. */
export function __setNewsletterBookkeeperForTest(bookkeeper) {
  activeBookkeeper = bookkeeper;
}

/** Test seam: snapshots of subscriber documents, as the audience scan records them. */
export function __setSubscriberSnapshotsForTest(entries) {
  subscriberSnapshots.clear();
  for (const [id, snapshot] of entries) subscriberSnapshots.set(id, snapshot);
}

async function initFirebase() {
  const { FieldValue } = await import('firebase-admin/firestore');
  firestoreFieldValue = FieldValue;
  db = await getFirestoreDb();
}

// ─── AI Model Chain ─────────────────────────────────────────

let callLLM;
let initScoreStore;
let flushScores;
let flushScoresBeforeExit;

async function initAI() {
  try {
    const ai = await import('./lib/ai-models.mjs');
    callLLM = ai.callLLM;
    initScoreStore = ai.initScoreStore;
    flushScores = ai.flushScores;
    flushScoresBeforeExit = ai.flushScoresBeforeExit;
    console.log('\u2705 AI model chain loaded');
  } catch (e) {
    console.warn('\u26a0\ufe0f AI models unavailable:', e.message);
    callLLM = null;
  }
}

// Focused AI chain for newsletter: top-scoring models across multiple providers.
// Avoids the 115+ model shotgun that causes cascading 429s and slow fallbacks.
// One briefing per locale + one call for both subjects of a locale = ≤8 calls per run.
// Models are still sorted by score at runtime, so the best performer leads.
// IMPORTANT: keep these strings in sync with the canonical IDs in scripts/lib/ai-models.mjs.
const NEWSLETTER_AI_CHAIN = [
  'codex-cli/gpt-6-luna',     // Codex Luna Max — primary editorial lane
  'gpt-4.1-nano',               // GitHub Models — proven workhorse in past sends
  // 'mistral/mistral-small-latest' tolto: Mistral e' in RETIRED_FREE_PROVIDERS
  // (HTTP 402 permanente dal 2026-09, vedi scripts/lib/ai-models.mjs).
  // Self-hosted local AI gateway (OmniRoute), same AI_MODELS.OMNIROUTE_AUTO
  // used by create-article.mjs's DEFAULT_CHAIN. Since 2026-07-29
  // (AI_COMPETING_TIERS default in ai-models.mjs) this is tier-0 BY DEFAULT —
  // it competes on real score against every free-tier cloud model above, it
  // is NOT pinned below them anymore. Bottom-of-array position here is
  // deliberate ramp-up (starts at score 0, same as DEFAULT_CHAIN — see
  // _lastResortTier/AI_COMPETING_TIERS doc comment in ai-models.mjs), not a
  // rank guarantee. Skipped entirely unless OMNIROUTE_ENABLED is set (see
  // "Setup OmniRoute" step in send-newsletter.yml) — inert no-op otherwise,
  // so it's safe to always list.
  'omniroute/auto',
];

/**
 * The ONE AI briefing a locale's readers share (see buildLocaleBriefingPrompt).
 * One retry: a single short or garbled answer would otherwise put the whole
 * locale on the static template. Both attempts share the caller's deadline.
 * `llm` defaults to the chain loaded by initAI; the benchmark injects its own.
 */
export async function generateLocaleBriefing(ctx, { deadlineMs, llm = callLLM } = {}) {
  if (!llm) return null;
  const { system, user } = buildLocaleBriefingPrompt(ctx);
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (deadlineMs && Date.now() >= deadlineMs) break;
    try {
      const result = await llm([
        { role: 'system', content: system },
        { role: 'user', content: user },
      ], { temperature: 0.7, maxTokens: 800, chain: NEWSLETTER_AI_CHAIN, deadlineMs });
      const html = sanitizeAIBriefingHtml(result);
      if (html) return html;
    } catch (e) {
      console.warn(`\u26a0\ufe0f AI briefing (${ctx.locale}) failed:`, e.message?.slice(0, 200));
    }
  }
  return null;
}

/**
 * Generate the shared locale briefing and every A/B subject template in one
 * AI call. The subject templates are rendered against each cohort's own jobs
 * during assembly, so this keeps the locale-level call budget while making a
 * job named in a subject come from the same data as the recipient's body.
 * One retry: a malformed structured answer or a short briefing must not put
 * the whole locale on partially generated content.
 */
export async function generateLocaleNewsletterContent(ctx, { deadlineMs, llm = callLLM, variants = listVariantIds() } = {}) {
  const emptySubjects = Object.fromEntries(variants.map((variant) => [variant, null]));
  if (!llm || variants.length === 0) return null;
  const { system, user, jsonSchema } = buildLocaleNewsletterContentPrompt({ ...ctx, variants });
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (deadlineMs && Date.now() >= deadlineMs) break;
    try {
      const result = await llm([
        { role: 'system', content: system },
        { role: 'user', content: user },
      ], {
        temperature: 0.7,
        maxTokens: 900 + 80 * variants.length,
        jsonSchema,
        chain: NEWSLETTER_AI_CHAIN,
        deadlineMs,
      });
      const answer = parseSubjectsAnswer(result);
      if (!answer || typeof answer.briefing !== 'string') {
        throw new Error(`no newsletter content object in the answer: ${String(result).slice(0, 120)}`);
      }
      const briefing = sanitizeAIBriefingHtml(answer.briefing);
      if (!briefing) throw new Error('combined newsletter briefing failed quality gate');
      const subjects = Object.fromEntries(variants.map((variant) => [
        variant,
        acceptAISubjectTemplate(answer.subjects?.[variant]),
      ]));
      return { briefing, subjects };
    } catch (e) {
      console.warn(`⚠️ AI newsletter content (${ctx.locale}) failed:`, e.message?.slice(0, 200));
    }
  }
  return { briefing: null, subjects: emptySubjects };
}

/**
 * Phase 2 composition: one AI locale-content response per locale
 * (`generate(locale)` → HTML/string or `{ briefing, subjects }`), then each
 * cohort's own jobs prepended by injectJobAndCompanyLinks. A locale without an
 * AI briefing uses the static template for its cohorts. AI calls therefore
 * scale with locales, never with cohorts.
 */
export async function composeCohortBriefings(cohorts, { locales, generate, exchangeRate }) {
  const localeBriefings = new Map();
  const localeContents = new Map();
  if (generate) {
    await pMap(locales, async (loc) => {
      const content = await generate(loc);
      const html = typeof content === 'string' ? content : content?.briefing;
      if (content && typeof content === 'object') {
        localeContents.set(loc, {
          briefing: html || null,
          subjects: content.subjects || {},
        });
      }
      if (html) {
        localeBriefings.set(loc, html);
      }
    }, Math.min(locales.length, AI_CONCURRENCY));
  }
  const briefingMap = new Map();
  let aiCohorts = 0;
  let fallbackCohorts = 0;
  for (const [key, cohort] of cohorts) {
    const localeHtml = localeBriefings.get(cohort.locale);
    if (localeHtml) aiCohorts++;
    else fallbackCohorts++;
    briefingMap.set(key, cohortBriefingHtml(localeHtml, cohort, exchangeRate));
  }
  return { briefingMap, localeBriefings, localeContents, aiCohorts, fallbackCohorts };
}

/**
 * The briefing one cohort receives: the locale's AI text (or the static
 * template), its own jobs linked and first, then the tool links. Job links are
 * injected for both AI and fallback briefings.
 */
function cohortBriefingHtml(localeHtml, cohort, exchangeRate) {
  const html = localeHtml || getFallbackBriefing(cohort.locale, exchangeRate);
  return injectToolLinks(injectJobAndCompanyLinks(html, cohort.matchedJobs, cohort.locale), cohort.locale);
}

/** Characters of the cohort briefing a subject receives as its "Theme". */
export const SUBJECT_THEME_CHARS = 100;

const stripTags = (html) => String(html || '').replace(/<[^>]+>/g, '');

/**
 * The fixed openings of the jobs paragraph ("Se cerchi qualcosa di concreto,
 * questa settimana ci sono "), the same words in every email of a locale.
 */
function jobsIntroOpenings(locale) {
  const i18n = JOB_FALLBACK_I18N[locale] || JOB_FALLBACK_I18N.it;
  const mark = '\u0000';
  return [i18n.introMulti(mark, mark), i18n.introSingle(mark)].map((s) => s.split(mark)[0]);
}

/**
 * The Theme text of a cohort briefing: its first SUBJECT_THEME_CHARS
 * characters without the jobs paragraph's fixed opening. With the opening,
 * most of the Theme was those same words every week, and the model copied
 * them into the subjects of both A/B arms ("💼 Suchst du etwas Konkretes in
 * Bellinzona?" in the curioso arm).
 */
function subjectThemeText(html, locale) {
  const text = stripTags(html);
  const opening = jobsIntroOpenings(locale).find((o) => text.startsWith(o));
  return (opening ? text.slice(opening.length) : text).slice(0, SUBJECT_THEME_CHARS);
}

/**
 * The Theme of a locale's subjects: the start of its largest cohort's
 * briefing (subjectThemeText). With `briefingMap` it is read from the finished
 * Phase 2. With `briefingFor(locale)` (a promise of the locale's AI text or
 * null) Phase 3 runs next to Phase 2 and waits for that text only when the
 * Theme depends on it: injectJobAndCompanyLinks puts the cohort's jobs
 * paragraph first when the model does not name the jobs, which the briefing
 * prompt forbids, and when that paragraph alone covers the Theme the briefing
 * cannot change it.
 */
async function localeSubjectTheme(rep, { briefingMap, briefingFor, exchangeRate }) {
  if (!rep) return '';
  if (briefingMap) return subjectThemeText(briefingMap.get(rep.key), rep.locale);
  const jobsTheme = subjectThemeText(injectJobAndCompanyLinks('', rep.matchedJobs, rep.locale), rep.locale);
  if (jobsTheme.length >= SUBJECT_THEME_CHARS) return jobsTheme;
  const localeHtml = briefingFor ? await briefingFor(rep.locale) : null;
  return subjectThemeText(cohortBriefingHtml(localeHtml, rep, exchangeRate), rep.locale);
}

/** Key of the subject for one (locale, A/B variant) pair. */
export function newsletterSubjectKey(loc, variant) {
  return `${loc}::${variant}`;
}

/**
 * Phase 3 composition: the subjects of every A/B variant of a locale from ONE
 * AI call. The largest cohort supplies the shared briefing context, but
 * `sharedAcrossLocale` tells the prompt builder to exclude its personalized
 * jobs and subscriber hints. `generate(ctx)` with `ctx.variants` returns
 * `{ [variant]: subject | null }`, with a null or missing subject falling back
 * to the variant's static subject. One call per locale.
 * Pass `briefingMap` (finished Phase 2) or `briefingFor` (Phase 2 running
 * alongside, see localeSubjectTheme).
 */
export async function composeLocaleSubjects(cohorts, { locales, variantIds, briefingMap = null, briefingFor = null, exchangeRate, generate }) {
  const localeRepresentatives = new Map();
  for (const [key, cohort] of cohorts) {
    const loc = cohort.locale;
    const existing = localeRepresentatives.get(loc);
    if (!existing || cohort.members.length > existing.members.length) {
      localeRepresentatives.set(loc, { ...cohort, key });
    }
  }

  const subjectMap = new Map();
  await pMap(locales, async (loc) => {
    const rep = localeRepresentatives.get(loc);
    const subjects = await generate({
      subscriber: rep?.subscriber || { locale: loc },
      exchangeRate,
      matchedJobs: rep?.matchedJobs || [],
      briefingSummary: await localeSubjectTheme(rep, { briefingMap, briefingFor, exchangeRate }),
      sharedAcrossLocale: true,
      variants: variantIds,
    });
    for (const variant of variantIds) {
      subjectMap.set(newsletterSubjectKey(loc, variant), subjects?.[variant] || getVariantFallback(variant, loc));
    }
  }, Math.min(locales.length, AI_CONCURRENCY)); // bounded parallel AI calls
  return subjectMap;
}

/**
 * Post-process AI briefing: ensure job titles and company names are linked
 * with the correct URLs. The AI is unreliable at copying exact URLs, so we
 * do a deterministic find-and-replace after generation.
 */
const JOB_FALLBACK_I18N = {
  it: {
    introSingle: (s) => `Se cerchi qualcosa di concreto, dai un'occhiata a ${s}.`,
    introMulti: (list, last) => `Se cerchi qualcosa di concreto, questa settimana ci sono ${list}, e ${last}.`,
    at: 'presso',
    in: 'a',
  },
  en: {
    introSingle: (s) => `Looking for something concrete? Check out ${s}.`,
    introMulti: (list, last) => `Looking for something concrete? This week there's ${list}, and ${last}.`,
    at: 'at',
    in: 'in',
  },
  de: {
    introSingle: (s) => `Auf der Suche nach etwas Konkretem? Schau dir ${s} an.`,
    introMulti: (list, last) => `Auf der Suche nach etwas Konkretem? Diese Woche gibt es ${list} und ${last}.`,
    at: 'bei',
    in: 'in',
  },
  fr: {
    introSingle: (s) => `Vous cherchez quelque chose de concret\u00a0? Jetez un œil à ${s}.`,
    introMulti: (list, last) => `Vous cherchez quelque chose de concret\u00a0? Cette semaine il y a ${list} et ${last}.`,
    at: 'chez',
    in: 'à',
  },
};

/** Mirror the build plugin's canonicalCompanySlug logic (slugify company name, not companyKey) */
function slugifyCompanyName(name) {
  return String(name || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').trim();
}

/**
 * Replace `nameEsc` in HTML text nodes only — skips matches inside tag attributes.
 * Uses the alternation trick: (<tag>) | (pattern). Tags pass through unchanged;
 * replaceFn is called only for text-node matches.
 * When flags lacks 'g', only the first text-node occurrence is replaced.
 */
function replaceOutsideTags(html, nameEsc, flags, replaceFn) {
  const wantsAll = flags.includes('g');
  const combinedFlags = wantsAll ? flags : flags + 'g'; // need g for alternation to scan all tags
  const re = new RegExp(`(<[^>]+>)|(${nameEsc})`, combinedFlags);
  let replaced = false;
  return html.replace(re, (_, tag, text) => {
    if (tag !== undefined) return tag;
    if (!wantsAll && replaced) return text;
    replaced = true;
    return replaceFn(text);
  });
}

/** Returns true if nameEsc appears in text content (outside HTML tags). */
function appearsInText(html, nameEsc) {
  const re = new RegExp(`(<[^>]+>)|(${nameEsc})`, 'gi');
  let found = false;
  html.replace(re, (_, tag, text) => { if (text !== undefined) found = true; });
  return found;
}

function injectJobAndCompanyLinks(html, jobs, locale = 'it') {
  if (!jobs || jobs.length === 0) return html;
  const linkStyle = 'color:#2563eb;text-decoration:underline;';
  const i18n = JOB_FALLBACK_I18N[locale] || JOB_FALLBACK_I18N.it;

  // Build linked job snippets for the fallback paragraph
  const linkedSnippets = [];

  for (const j of jobs.slice(0, 3)) {
    const jobUrl = j.url ? `${BASE_URL}${j.url.startsWith('/') ? j.url : '/' + j.url}` : '';
    // Reuse the upstream-validated hub URL from matchJobsForSubscriber (gated on
    // the emitted-hub allow-set, #2530) rather than re-deriving an UNGATED slug
    // here — a company present only on expired jobs has no emitted hub and would
    // 404. Absent companyUrl → omit the company link (safe).
    const companyUrl = j.companyUrl || '';

    let foundTitle = false;

    // For each name: strip any existing <a> wrapping (AI may have used wrong URLs),
    // then strip <strong>, then inject correct link.
    if (j.title) {
      const titleEsc = j.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      html = html.replace(new RegExp(`<a[^>]*>\\s*(${titleEsc})\\s*</a>`, 'gi'), '$1');
      html = html.replace(new RegExp(`<strong>(${titleEsc})</strong>`, 'gi'), '$1');
      if (jobUrl && appearsInText(html, titleEsc)) {
        html = replaceOutsideTags(html, titleEsc, 'i', (m) => `<a target="_blank" rel="noopener noreferrer" href="${jobUrl}" style="${linkStyle}">${m}</a>`);
        foundTitle = true;
      }
    }

    if (j.company) {
      // Build candidate names: full name + short name (before any parenthesis/dash/comma)
      const shortCompany = j.company.replace(/[\s(/-].*$/, '').trim();
      const companyNames = [...new Set([j.company, shortCompany].filter(Boolean))];
      let companyLinked = false;
      for (const name of companyNames) {
        if (companyLinked) break;
        const nameEsc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        html = html.replace(new RegExp(`<a[^>]*>\\s*(${nameEsc})\\s*</a>`, 'gi'), '$1');
        html = html.replace(new RegExp(`<strong>(${nameEsc})</strong>`, 'gi'), '$1');
        if (companyUrl && appearsInText(html, nameEsc)) {
          html = replaceOutsideTags(html, nameEsc, 'i', (m) => `<a target="_blank" rel="noopener noreferrer" href="${companyUrl}" style="${linkStyle}">${m}</a>`);
          companyLinked = true;
        }
      }
    }

    // Collect snippet for fallback paragraph if title wasn't found in AI text
    if (!foundTitle && jobUrl && j.title) {
      const titleLink = `<a target="_blank" rel="noopener noreferrer" href="${jobUrl}" style="${linkStyle}">${j.title}</a>`;
      const companyPart = j.company && companyUrl
        ? ` ${i18n.at} <a target="_blank" rel="noopener noreferrer" href="${companyUrl}" style="${linkStyle}">${j.company}</a>`
        : j.company ? ` ${i18n.at} ${j.company}` : '';
      const locationPart = j.location ? ` ${i18n.in} ${j.location}` : '';
      linkedSnippets.push(`${titleLink}${companyPart}${locationPart}`);
    }
  }

  // If AI didn't mention any jobs, prepend a paragraph with job links
  if (linkedSnippets.length > 0) {
    const jobIntro = linkedSnippets.length === 1
      ? i18n.introSingle(linkedSnippets[0])
      : i18n.introMulti(linkedSnippets.slice(0, -1).join(', '), linkedSnippets[linkedSnippets.length - 1]);
    html = `<p style="font-size:14px;color:#334155;line-height:1.65;margin:0 0 14px;">${jobIntro}</p>` + html;
  }

  return html;
}

/**
 * Inject hyperlinks for well-known tools/features mentioned in the AI briefing.
 * The AI reliably names these but rarely links them; we do it deterministically.
 */
const TOOL_LINK_PATTERNS = [
  // Order matters: longer/more-specific patterns first
  { pattern: /Confronto LAMal/gi,       url: '/compara-servizi/confronta-casse-malati' },
  { pattern: /Calcola(?:tore)? stipendio/gi, url: '/calcolatore' },
  { pattern: /3[°ºo]\s*pilastro\s*3a/gi, url: '/fisco/terzo-pilastro-3a' },
  { pattern: /3[°ºo]\s*pilastro/gi,     url: '/fisco/terzo-pilastro-3a' },
  { pattern: /cambio valuta/gi,          url: '/compara-servizi/cambio-franco-euro' },
  { pattern: /tasso di cambio/gi,        url: '/compara-servizi/cambio-franco-euro' },
  { pattern: /LAMal/g,                   url: '/compara-servizi/confronta-casse-malati' },
];

function injectToolLinks(html, locale = 'it') {
  if (!html) return html;
  const linkStyle = 'color:#2563eb;text-decoration:underline;';
  for (const { pattern, url } of TOOL_LINK_PATTERNS) {
    // Skip if already linked (text is inside an existing <a> tag)
    // Simple heuristic: replace only the first occurrence not already inside <a>
    html = html.replace(pattern, (match, offset) => {
      // Check if this match is already inside an anchor
      const before = html.slice(0, offset);
      const openAnchors = (before.match(/<a[\s>]/gi) || []).length;
      const closeAnchors = (before.match(/<\/a>/gi) || []).length;
      if (openAnchors > closeAnchors) return match; // inside an existing <a>
      const absUrl = `${BASE_URL}${url}`;
      return `<a target="_blank" rel="noopener noreferrer" href="${absUrl}" style="${linkStyle}">${match}</a>`;
    });
  }
  return html;
}

/**
 * Sanitize AI-generated briefing HTML:
 * 1. Wrap bare text in <p> tags, close unclosed <p>
 * 2. Detect truncated text → trim to last complete sentence (rebuilt as clean <p> blocks)
 * 3. Final tag balance: remove orphan closing tags, close orphan opens
 * 4. Quality gate: minimum 50 words
 */
function sanitizeAIBriefingHtml(raw) {
  if (!raw) return null;
  let html = raw.trim();

  // Strip markdown code fences if model wrapped output
  html = html.replace(/^```html?\s*/i, '').replace(/\s*```$/, '').trim();

  // Convert leaked markdown to HTML. AI models occasionally output **bold** or
  // *italic* despite the system prompt asking for HTML — without conversion the
  // raw asterisks render literally in the email (e.g. "**5'000 CHF**"). Run bold
  // before italic so the ** patterns are consumed first.
  html = html.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  // Markdown links [text](url) → strip to plain text. injectJobAndCompanyLinks
  // re-adds correct hyperlinks; raw markdown links would render as literal text.
  html = html.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // Strip ALL <a> tags from AI output (keep inner text).
  // injectJobAndCompanyLinks() re-adds links with correct, validated URLs.
  // AI models frequently generate malformed hrefs (nested URLs, broken quotes)
  // that corrupt the final HTML — e.g. <a href="url1"url2" style="...">
  html = html.replace(/<a\b[^>]*>/gi, '').replace(/<\/a>/gi, '');
  // Clean orphaned HTML attribute fragments left from malformed tags
  // e.g. -bellinzona/" style="color:#2563eb;text-decoration:underline;">
  html = html.replace(/[a-z0-9\-/]*"\s*style="[^"]*"\s*>/gi, '');
  // Remove bare URL fragments leaked into text from broken href attributes
  html = html.replace(/https?:\/\/[^\s<"]+/g, '');

  // If no <p> tags, wrap in <p>
  if (!html.includes('<p>') && !html.includes('<p ')) {
    html = '<p>' + html.replace(/\n\n+/g, '</p><p>') + '</p>';
  }

  // Close unclosed <p> tags (need well-formed blocks for trimming)
  const pOpen = (html.match(/<p[\s>]/gi) || []).length;
  const pClose = (html.match(/<\/p>/gi) || []).length;
  if (pOpen > pClose) {
    for (let i = 0; i < pOpen - pClose; i++) html += '</p>';
  }

  // Extract plain text for quality checks
  const fullPlainText = html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

  // Detect truncated text: if overall text doesn't end with punctuation, trim
  // We trim from the HTML directly to preserve inline tags (links, bold, etc.)
  if (fullPlainText.length > 0 && !/[.!?\u00bb\u201d\u2019')]$/.test(fullPlainText)) {
    const lastSentenceEnd = fullPlainText.search(/[.!?][^.!?]*$/);
    if (lastSentenceEnd > 0) {
      // Check if truncation would drop any <a> links — if so, skip truncation
      // to preserve job hyperlinks which are the most valuable part of the briefing
      const droppedHtmlRegion = html.slice(html.length - (fullPlainText.length - lastSentenceEnd) * 2); // rough estimate
      if (/<a\s+href/i.test(html) && !/<a\s+href/i.test(html.slice(0, html.length / 2 | 0)) && /<a\s+href/i.test(html.slice(html.length / 2 | 0))) {
        // Links are concentrated in the second half — truncation would likely kill them
        // Just close any open tags and keep the full text
        console.warn('\u26a0\ufe0f AI briefing: skipping truncation to preserve job links');
        const openTags = [];
        const tagRe = /<\/?([a-z]+)[\s>]/gi;
        let m;
        while ((m = tagRe.exec(html))) {
          if (m[0].startsWith('</')) openTags.pop();
          else openTags.push(m[1]);
        }
        while (openTags.length) html += '</' + openTags.pop() + '>';
        if (!html.endsWith('</p>')) html += '</p>';
      } else {
      const keepPlain = fullPlainText.slice(0, lastSentenceEnd + 1);
      const droppedText = fullPlainText.slice(lastSentenceEnd + 1).trim();
      console.warn(`\u26a0\ufe0f AI briefing: trimmed truncated tail (kept ${keepPlain.length}/${fullPlainText.length} chars): dropped "${droppedText.slice(0, 80)}"`);
      // Walk the HTML character-by-character, mapping plain-text offset to HTML offset
      // so we can cut at the right place while preserving inline tags
      let plainIdx = 0;
      let htmlCutIdx = html.length;
      let inTag = false;
      for (let i = 0; i < html.length; i++) {
        if (html[i] === '<') { inTag = true; continue; }
        if (html[i] === '>') { inTag = false; continue; }
        if (!inTag) {
          if (plainIdx === lastSentenceEnd) {
            // Include this character (the sentence-ending punctuation)
            htmlCutIdx = i + 1;
            break;
          }
          plainIdx++;
        }
      }
      html = html.slice(0, htmlCutIdx);
      // Close any tags we may have cut through
      const openTags = [];
      const tagRe = /<\/?([a-z]+)[\s>]/gi;
      let m;
      while ((m = tagRe.exec(html))) {
        if (m[0].startsWith('</')) openTags.pop();
        else openTags.push(m[1]);
      }
      while (openTags.length) html += '</' + openTags.pop() + '>';
      // Ensure wrapped in <p> if the cut removed closing </p>
      if (!html.endsWith('</p>')) html += '</p>';
      } // end else (no links to preserve)
    } else {
      console.warn('\u26a0\ufe0f AI briefing: no complete sentence found \u2014 falling back');
      return null;
    }
  }

  // Final tag balance: remove orphan closing tags, close orphan opens
  const inlineTags = ['a', 'strong', 'em', 'b', 'i'];
  for (const tag of inlineTags) {
    const openRe = new RegExp('<' + tag + '[\\s>]', 'gi');
    const closeRe = new RegExp('</' + tag + '>', 'gi');
    const opens = (html.match(openRe) || []).length;
    const closes = (html.match(closeRe) || []).length;
    if (closes > opens) {
      // Remove excess closing tags from the end
      for (let i = 0; i < closes - opens; i++) {
        const lastIdx = html.lastIndexOf('</' + tag + '>');
        if (lastIdx >= 0) {
          html = html.slice(0, lastIdx) + html.slice(lastIdx + ('</' + tag + '>').length);
        }
      }
    } else if (opens > closes) {
      // Close unclosed tags before last </p>
      const lastP = html.lastIndexOf('</p>');
      const pos = lastP > 0 ? lastP : html.length;
      let closers = '';
      for (let i = 0; i < opens - closes; i++) closers += '</' + tag + '>';
      html = html.slice(0, pos) + closers + html.slice(pos);
    }
  }

  // Minimum quality: at least 50 words
  const wordCount = html.replace(/<[^>]+>/g, '').trim().split(/\s+/).length;
  if (wordCount < 50) {
    console.warn(`\u26a0\ufe0f AI briefing too short (${wordCount} words) \u2014 falling back`);
    return null;
  }

  return html;
}

const NEWSLETTER_SUBJECT_TEMPLATE_TOKEN = /\{\{(job_count|job_title|company|location)\}\}/g;

/** An AI subject line as sent, or null when it is unusable. */
export function acceptAISubject(text) {
  if (typeof text !== 'string') return null;
  const raw = text.trim().replace(/^["']|["']$/g, '');
  // Reject degenerate AI output (empty, too short, emoji-only) so the caller
  // can fall back to the variant's static subject. Without this guard a 1-char
  // emoji subject like "💼" sneaks past `subject || getVariantFallback(...)`
  // (truthy) and trips the inlineQaCheck `length < 10` gate, aborting the
  // entire send. Require at least 10 chars AND a 3+ letter run to ensure real text.
  if (raw.length < 10 || !/[\p{L}]{3,}/u.test(raw)) return null;
  // Ensure subject is a complete sentence — never truncate. A word-boundary
  // cut still risks lopping off the sentence's final word (e.g. "...il ruolo
  // più" with "cliccato" chopped off) since it only checks for *a* space,
  // not whether the cut lands after a complete clause. Safer to discard an
  // over-limit AI subject and let the caller fall back to the static subject
  // than to ship a grammatically broken one.
  if (raw.length > 55) return null;
  return raw;
}

/**
 * An AI subject template, or null when the model returned unsupported
 * placeholders/markup. The final 10..55 character gate runs after the
 * recipient's job values have been substituted by renderNewsletterSubject.
 */
export function acceptAISubjectTemplate(text) {
  if (typeof text !== 'string') return null;
  const raw = text.trim().replace(/^["']|["']$/g, '');
  if (raw.length < 10 || raw.length > 120 || /[\r\n<>]/.test(raw)) return null;
  const withoutAllowedTokens = raw.replace(NEWSLETTER_SUBJECT_TEMPLATE_TOKEN, 'dato');
  if (/\{\{|\}\}|[{}]/.test(withoutAllowedTokens)) return null;
  if (!/[\p{L}]{3,}/u.test(withoutAllowedTokens)) return null;
  return raw;
}

/**
 * Fill a locale subject template with the exact jobs that will be rendered in
 * the recipient's body. A malformed/overlong personalized result degrades to
 * the existing static variant fallback rather than truncating a sentence.
 */
export function renderNewsletterSubject(template, { matchedJobs = [], locale = 'it', variant } = {}) {
  const fallback = getVariantFallback(variant, locale);
  if (typeof template !== 'string') return fallback;
  const jobs = Array.isArray(matchedJobs) ? matchedJobs : [];
  const job = jobs[0] || {};
  let missingValue = false;
  const values = {
    job_count: jobs.length ? String(Math.min(jobs.length, NEWSLETTER_JOB_LIMIT)) : '',
    job_title: job.title,
    company: job.company,
    location: job.location,
  };
  const rendered = template.replace(NEWSLETTER_SUBJECT_TEMPLATE_TOKEN, (_, token) => {
    const value = String(values[token] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!value) missingValue = true;
    return value;
  });
  if (missingValue) return fallback;
  return acceptAISubject(rendered) || fallback;
}

/** The JSON object of a subjects answer: a string (fenced or not) or an already-parsed object. */
function parseSubjectsAnswer(result) {
  if (result && typeof result === 'object') return result;
  const text = String(result ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const parsed = JSON.parse(text.slice(start, end + 1));
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

/**
 * Every A/B subject of a locale from ONE AI call (buildSubjectVariantsPrompt):
 * `{ [variant]: subject | null }` for `ctx.variants`. A variant is null when
 * its subject is missing or fails acceptAISubject, and every variant is null
 * when the call fails; the caller falls back to each variant's static subject.
 */
export async function generateAISubjects(ctx, { deadlineMs, llm = callLLM } = {}) {
  const variants = ctx.variants || [];
  const subjects = Object.fromEntries(variants.map((v) => [v, null]));
  if (!llm || variants.length === 0) return subjects;
  try {
    const { system, user, jsonSchema } = buildSubjectVariantsPrompt(ctx);
    const result = await llm([
      { role: 'system', content: system },
      { role: 'user', content: user },
    ], { temperature: 0.8, maxTokens: 80 * variants.length, jsonSchema, chain: NEWSLETTER_AI_CHAIN, deadlineMs });
    const answer = parseSubjectsAnswer(result);
    if (!answer) throw new Error(`no JSON object in the answer: ${String(result).slice(0, 120)}`);
    for (const v of variants) subjects[v] = acceptAISubject(answer[v]);
  } catch (e) {
    console.warn(`⚠️ AI subjects (${ctx.subscriber?.locale || 'it'}) failed:`, e.message?.slice(0, 200));
  }
  return subjects;
}

// ─── Unsubscribe / Auth URLs ────────────────────────────────

// makeUnsubscribeUrl / makeResubscribeUrl / makePreferencesUrl live in
// services/newsletterUrls.mjs (shared with send-job-alerts.mjs and the
// sunset/win-back runner so the HMAC token scheme can't drift, AGENTS.md #6).

// makeAuthenticatedUrl / shouldWrapNewsletterHref / generateAutologinCode all
// live in services/newsletterUrls.mjs (canonical under functions/src/lib/), shared
// with the win-back/sunset runner and the welcome email so the autologin HMAC
// scheme and the wrapping rules can't drift. Deterministic, never-expiring; the
// client exchanges the code for a fresh token via Cloud Function.
//
// isOwnRewritableHref, not shouldWrapAuthenticatedHref (#5725). This filter
// answers "may this href be rewritten at all", and it stays wide so every
// on-site link keeps its utm_medium/utm_campaign — GA4's Email channel grouping
// keys on utm_medium and narrowing this would move the whole newsletter into
// `direct`. WHETHER a link gets the `ne`/`ac` pair is no longer decided here at
// all: makeAuthenticatedUrl checks the fail-closed perimeter itself, so the
// weekly briefing's article/hub/tool/home links come out with attribution and
// no credential, and only the footer preferences + ?action= links keep one.
const shouldWrapNewsletterHref = isOwnRewritableHref;
const NEWSLETTER_UTM_SOURCE = 'newsletter';
const NEWSLETTER_UTM_MEDIUM = 'email';

async function personalizeHtmlForRecipient(email, html, campaignId = weeklyCampaignId()) {
  const hrefMatches = [...html.matchAll(/href="([^"]+)"/g)];
  if (!hrefMatches.length) return html;

  // Generate ONE HMAC autologin code per subscriber (reused for all links, never expires)
  const autologinCode = generateAutologinCode(email);

  const replacements = new Map();
  const uniqueHrefs = [...new Set(hrefMatches.map((m) => m[1]).filter(shouldWrapNewsletterHref))];
  for (const href of uniqueHrefs) {
    const decodedHref = href.replace(/&amp;/g, '&');
    const wrapped = makeAuthenticatedUrl(decodedHref, email, {
      autologinCode,
      utmSource: NEWSLETTER_UTM_SOURCE,
      utmMedium: NEWSLETTER_UTM_MEDIUM,
      utmCampaign: campaignId,
      preserveExistingUtmMedium: true,
    });
    replacements.set(href, wrapped.replace(/&/g, '&amp;'));
  }

  let personalized = html;
  for (const [original, wrapped] of replacements.entries()) {
    personalized = personalized.replaceAll(`href="${original}"`, `href="${wrapped}"`);
  }
  return personalized;
}

/**
 * Synchronous HTML personalization using a pre-generated autologin code.
 * Used by the optimized pipeline where codes are generated in bulk beforehand.
 */
export function personalizeHtmlWithToken(email, html, autologinCode, rankingContext = null) {
  const hrefMatches = [...html.matchAll(/href="([^"]+)"/g)];
  if (!hrefMatches.length) return html;

  const utmCampaign = rankingContext?.newsletterId || weeklyCampaignId();
  const replacements = new Map();
  const uniqueHrefs = [...new Set(hrefMatches.map((m) => m[1]).filter(shouldWrapNewsletterHref))];
  for (const href of uniqueHrefs) {
    const decodedHref = href.replace(/&amp;/g, '&');
    let trackedHref = decodedHref;
    if (rankingContext && !decodedHref.includes('je=1')) {
      let targetPath = '';
      try {
        targetPath = new URL(decodedHref, BASE_URL).pathname.replace(/\/+$/, '');
      } catch {
        targetPath = '';
      }
      const matchedIndex = targetPath && Array.isArray(rankingContext.jobs)
        ? rankingContext.jobs.findIndex((job) => {
          if (!job?.url) return false;
          try {
            const jobPath = new URL(directUrl(job.url), BASE_URL).pathname.replace(/\/+$/, '');
            return jobPath === targetPath;
          } catch {
            return false;
          }
        })
        : -1;
      if (matchedIndex >= 0) {
        const job = rankingContext.jobs[matchedIndex];
        trackedHref = appendJobRankingParams(decodedHref, {
          jobId: stableJobId(job),
          surface: 'newsletter',
          surfaceId: rankingContext.surfaceId,
          deliveryId: rankingContext.deliveryId,
          position: matchedIndex + 1,
          variant: rankingContext.variant,
          newsletterId: rankingContext.newsletterId,
          rankingScore: job.ranking?.rankingScore,
          relevanceScore: job.ranking?.relevanceScore,
        });
      }
    }
    const wrapped = makeAuthenticatedUrl(trackedHref, email, {
      autologinCode,
      utmSource: NEWSLETTER_UTM_SOURCE,
      utmMedium: NEWSLETTER_UTM_MEDIUM,
      utmCampaign,
      preserveExistingUtmMedium: true,
    });
    replacements.set(href, wrapped.replace(/&/g, '&amp;'));
  }

  let personalized = html;
  for (const [original, wrapped] of replacements.entries()) {
    personalized = personalized.replaceAll(`href="${original}"`, `href="${wrapped}"`);
  }
  return personalized;
}

// ─── Content fetchers ───────────────────────────────────────

const PROVIDERS = [
  { name: 'Wise', feePct: 0.0025, maxFeePct: 0.0033, fixedChf: 0 },
  { name: 'Cambiovalute.ch', feePct: 0.0031, maxFeePct: 0.0045, fixedChf: 0 },
  { name: 'Revolut', feePct: 0.0028, maxFeePct: 0.0038, fixedChf: 0 },
];

// Candidate pool size must comfortably exceed MAX_HISTORY (26) so rotation
// never collapses to "every top-viewed article is in the exclude list".
const TOP_ARTICLES_LIMIT = 50;

async function fetchTopArticles() {
  try {
    const snap = await db.collection('article_views').orderBy('views', 'desc').limit(TOP_ARTICLES_LIMIT).get();
    if (snap.empty) return [];
    return snap.docs.map((d) => ({
      id: d.id,
      title: d.id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      url: `/articoli-frontaliere/${d.id}`,
      views: d.data().views || 0,
      lastViewed: d.data().lastViewed?.toDate?.() || null,
    }));
  } catch (e) {
    console.warn('\u26a0\ufe0f Top articles fetch failed:', e.message);
    return [];
  }
}

/**
 * Second-tier featured-article pool: most recently *published* articles,
 * regardless of views. Used by selectFeaturedArticleId when the views-based
 * pool is exhausted \u2014 promotes new content instead of looping on evergreens.
 *
 * Reads data/blog-articles/*.json (each file carries a `publishedAt` ISO
 * string) and returns at most {limit} article IDs sorted newest first.
 */
function fetchRecentlyPublishedArticleIds(limit = 30) {
  try {
    const dir = new URL('../data/blog-articles/', import.meta.url);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    const articles = [];
    for (const file of files) {
      try {
        const raw = fs.readFileSync(new URL(file, dir), 'utf8');
        const data = JSON.parse(raw);
        const ts = Date.parse(data.publishedAt || '');
        if (!Number.isNaN(ts)) {
          articles.push({ id: data.id || file.replace(/\.json$/, ''), ts });
        }
      } catch {
        // Skip unparseable file
      }
    }
    articles.sort((a, b) => b.ts - a.ts);
    return articles.slice(0, limit).map((a) => a.id);
  } catch (e) {
    console.warn('\u26a0\ufe0f Recently published articles scan failed:', e.message);
    return [];
  }
}

/**
 * Build a `getPublishedAt(id) => Date|null` lookup over `data/blog-articles/*.json`.
 *
 * Used by `selectFeaturedArticleId` to penalize "evergreen" articles (older
 * than 1 year). Legacy evergreens stored under `services/locales/blog-meta-*.ts`
 * have no JSON file \u2192 the getter returns `null`, which the selector treats as
 * "unknown publish date \u2192 evergreen" \u2192 de-prioritized.
 */
function buildPublishedAtLookup() {
  const map = new Map();
  try {
    const dir = new URL('../data/blog-articles/', import.meta.url);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    for (const file of files) {
      try {
        const raw = fs.readFileSync(new URL(file, dir), 'utf8');
        const data = JSON.parse(raw);
        const ts = Date.parse(data.publishedAt || '');
        if (Number.isNaN(ts)) continue;
        const id = data.id || file.replace(/\.json$/, '');
        map.set(id, new Date(ts));
      } catch {
        // Skip unparseable file
      }
    }
  } catch {
    // Directory missing in test environments \u2014 return empty map; everything
    // resolves to null, which evergreen-checks treat as "old".
  }
  return (id) => map.get(id) || null;
}

// getBlogSlug / loadBlogMeta / localizeArticle / localePathPrefix live in
// ./lib/articleContent.mjs (shared with
// the dormant-tier win-back runner, scripts/newsletter-winback-campaign.mjs,
// so the slug/meta-file parsing logic can't drift between the two senders).

const DEFAULT_ARTICLE_ID = 'comuni-migliori-frontalieri';

/**
 * Pick the best featured article for the newsletter.
 * Returns a function (locale) => article object, so each subscriber gets localized content.
 * Uses Firestore article_views (most viewed this week), falls back to hardcoded default.
 */
// ─── _meta_ doc memoization ─────────────
// newsletter_subscribers/_meta_ is read by 5 functions per send-newsletter
// run. Only this process mutates it during a run, so an in-process cache
// with write-through stays consistent.
let _metaCache = null;
let _metaPromise = null;

/**
 * Whether the site-wide preferred send hour has to be written to `_meta_`
 * (perf-plan email senders, C5). The hour is what the other senders read; the
 * sample size and `updated_at` are informational, so they are refreshed at most
 * once a week. A missing or unreadable stored value always writes.
 */
export function shouldPersistGlobalPreferredHour(meta, next, nowMs, refreshMs = 7 * 24 * 60 * 60 * 1000) {
  const stored = meta || {};
  if (!('global_preferred_send_hour_utc' in stored)) return true;
  const sameHour = (stored.global_preferred_send_hour_utc ?? null) === (next?.hourUtc ?? null);
  if (!sameHour) return true;
  const updated = stored.global_preferred_send_updated_at;
  const updatedMs = typeof updated?.toMillis === 'function' ? updated.toMillis() : (updated instanceof Date ? updated.getTime() : Number(updated));
  return !Number.isFinite(updatedMs) || nowMs - updatedMs >= refreshMs;
}

/** Rotation history slides on the first run of a campaign that actually sent, never on a resume. */
export function shouldPersistRotation({ mode, confirmedSent, isResume }) {
  return mode === 'send' && confirmedSent > 0 && !isResume;
}

function metaDocRef() {
  return db.collection('newsletter_subscribers').doc('_meta_');
}

async function readMetaDoc() {
  if (_metaCache !== null) return _metaCache;
  if (_metaPromise) return _metaPromise;
  _metaPromise = (async () => {
    try {
      const doc = await metaDocRef().get();
      _metaCache = doc.exists ? (doc.data() || {}) : {};
    } catch {
      _metaCache = {};
    }
    return _metaCache;
  })();
  return _metaPromise;
}

async function writeMetaDoc(updates) {
  await metaDocRef().set(updates, { merge: true });
  if (_metaCache === null) await readMetaDoc();
  Object.assign(_metaCache, updates);
}

async function fetchRecentlyFeaturedArticles() {
  if (!db) return [];
  const data = await readMetaDoc();
  return data.recently_featured_articles || [];
}

async function saveRecentlyFeaturedArticle(articleId) {
  if (!db) return;
  // 2026-05-19: bumped from 12 → 26 weeks (~6 months) after subscriber feedback
  // that featured articles felt familiar. The old window cycled every ~3 months,
  // long enough for evergreens to keep resurfacing.
  const MAX_HISTORY = 26;
  try {
    const history = await fetchRecentlyFeaturedArticles();
    const updated = [articleId, ...history.filter(id => id !== articleId)].slice(0, MAX_HISTORY);
    await writeMetaDoc({ recently_featured_articles: updated });
  } catch (e) {
    console.warn('\u26a0\ufe0f Save featured article history failed:', e.message);
  }
}

// \u2500\u2500\u2500 Job rotation (mirrors article rotation) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
const RECENTLY_FEATURED_JOBS_KEY = 'recently_featured_jobs';
// Each weekly send flattens 4 cards across N subscribers into 100+ distinct
// slugs (personalization expands the set). Keeping the window large enough to
// cover ~3-4 weeks of distinct featured slugs prevents popular jobs from
// resurfacing every other send.
const MAX_FEATURED_JOBS_HISTORY = 100;

async function fetchRecentlyFeaturedJobs() {
  if (!db) return [];
  const data = await readMetaDoc();
  return data[RECENTLY_FEATURED_JOBS_KEY] || [];
}

async function saveRecentlyFeaturedJobs(slugs) {
  if (!db || !slugs.length) return;
  try {
    const existing = await fetchRecentlyFeaturedJobs();
    const updated = [...new Set([...slugs, ...existing])].slice(0, MAX_FEATURED_JOBS_HISTORY);
    await writeMetaDoc({ [RECENTLY_FEATURED_JOBS_KEY]: updated });
    console.log(`\u2705 Job rotation: saved ${updated.length} recently featured slugs`);
  } catch (e) {
    console.warn('\u26a0\ufe0f Save recently featured jobs failed:', e.message);
  }
}

// \u2500\u2500\u2500 Job alert matching \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

/**
 * Returns true if the job matches any of the subscriber's active alerts.
 * Within each filter type: OR logic (any match is enough).
 * Across filter types: AND logic (all non-empty filters must match).
 */
function jobMatchesAlerts(job, alerts) {
  if (!alerts || alerts.length === 0) return false;
  const title = (job.title || '').toLowerCase();
  const company = (job.company || '').toLowerCase();
  const location = (job.location || '').toLowerCase();
  const contract = (job.rawContract || job.contract || '').toLowerCase();
  const sector = (job.sector || '').toLowerCase();

  return alerts.some((alert) => {
    if (!alert.active) return false;
    const kwOk = !alert.keywords?.length ||
      alert.keywords.some((k) => title.includes(k.toLowerCase()) || company.includes(k.toLowerCase()));
    const locOk = !alert.locations?.length ||
      alert.locations.some((l) => location.includes(l.toLowerCase()));
    const ctOk = !alert.contractTypes?.length ||
      alert.contractTypes.some((c) => contract.includes(c.toLowerCase()));
    const secOk = !alert.sectors?.length ||
      alert.sectors.some((s) => sector.includes(s.toLowerCase()) || title.includes(s.toLowerCase()));
    return kwOk && locOk && ctOk && secOk;
  });
}

async function pickFeaturedArticle() {
  let bestId = DEFAULT_ARTICLE_ID;

  if (db) {
    try {
      const [topArticles, recentlyFeatured] = await Promise.all([
        fetchTopArticles(),
        fetchRecentlyFeaturedArticles(),
      ]);
      const recentlyPublished = fetchRecentlyPublishedArticleIds();
      const getPublishedAt = buildPublishedAtLookup();
      const hasMeta = (id) => !!loadBlogMeta(id, 'it');
      const pick = selectFeaturedArticleId(
        topArticles,
        recentlyFeatured,
        hasMeta,
        Date.now(),
        recentlyPublished,
        getPublishedAt,
      );
      if (pick.id) {
        bestId = pick.id;
        const best = topArticles.find((a) => a.id === pick.id);
        const reasonLabel = {
          'fresh': '',
          'recent-publication': ' (recently published, promoting)',
          'fresh-evergreen': ' (no fresh-published alternative, reusing evergreen)',
          'rotation-exhausted': ' (rotation exhausted, reusing)',
        }[pick.reason] || '';
        console.log(`\ud83d\udcf0 Featured article: "${pick.id}" (${best?.views ?? '?'} views)${reasonLabel}`);
        if (recentlyFeatured.length > 0) {
          console.log(`   Recently featured (excluded): ${recentlyFeatured.join(', ')}`);
        }
      } else if (topArticles.length > 0) {
        console.warn(`\u26a0\ufe0f No blog meta for any top article (${topArticles.length} candidates), using default`);
      }
    } catch (e) {
      console.warn('\u26a0\ufe0f Featured article pick failed:', e.message);
    }
  }

  // Cache per locale to avoid re-reading files for each subscriber
  const cache = new Map();
  const getArticle = (locale) => {
    const lang = locale || 'it';
    if (cache.has(lang)) return cache.get(lang);
    const article = localizeArticle(bestId, lang) || localizeArticle(DEFAULT_ARTICLE_ID, lang);
    cache.set(lang, article);
    return article;
  };
  getArticle.articleId = bestId;
  getArticle.persistRotation = () => saveRecentlyFeaturedArticle(bestId);
  return getArticle;
}

/**
 * Build a synthetic subscriber whose engagement level + acquisition signals
 * resolve (via describeSegment) to the requested segment id — used ONLY by
 * `--preview --segment=<id>` so segment content assembly can be inspected
 * without a matching Firestore row. Not used by the real send path.
 *
 * @param {string} segmentId e.g. "hot_jobs", "warm_articles", "digest", "dormant"
 */
function synthesizeSubscriberForSegment(segmentId) {
  const base = {
    email: 'preview@example.com',
    sourceChannel: 'newsletter_page',
    locationInterest: null,
    sectorInterest: null,
    preferences: { jobs: true, taxUpdates: true },
  };
  if (segmentId === 'digest') return { ...base, engagementLevel: 'cool' };
  if (segmentId === 'dormant') return { ...base, engagementLevel: 'dormant' };
  const [level, interest] = segmentId.split('_');
  const INTEREST_SIGNALS = {
    jobs: { sourceComponent: 'JobBoard' },
    articles: { sourceRouteFamily: 'article_detail' },
    utility: { sourceComponent: 'TaxCalendar' },
    general: {},
  };
  return { ...base, engagementLevel: level || 'hot', ...(INTEREST_SIGNALS[interest] || {}) };
}


export function loadLocalJobsData({
  jobsPath = fileURLToPath(new URL('../data/jobs.json', import.meta.url)),
  slicesDirPath = fileURLToPath(new URL('../data/jobs/by-crawler/', import.meta.url)),
  statsPath = fileURLToPath(new URL('../data/jobs-stats.json', import.meta.url)),
} = {}) {
  let jobs = [];
  let jobStats = {};
  let primaryError = null;

  // Primary: read assembled data/jobs.json
  try {
    jobs = readJsonFile(jobsPath);
    if (!Array.isArray(jobs)) throw new Error('data/jobs.json must contain an array');
  } catch (error) {
    primaryError = error;
    // Fallback: assemble from per-crawler slices (handles CI when assembly step failed)
    //
    // The missing directory is reported explicitly. Before #6776 this path read
    // the directory with fs.readdirSync, so an absent data/jobs/by-crawler threw
    // ENOENT into the catch below and printed "Local jobs load failed"; the
    // shared listSliceFileNames() returns [] instead, which is right for the
    // maintenance scripts but left the newsletter sending with jobs=[] and no
    // diagnostic at all — the one caller for which an empty job list is not a
    // fact about the data but a broken checkout.
    //
    // An EXISTING but empty directory stays silent on purpose: that is a
    // legitimate state (every slice pruned) and not the same failure.
    try {
      const { state, files: sliceFiles } = readSliceDirectory(slicesDirPath);
      if (state === 'missing') {
        throw new Error(`crawler slice directory missing at ${slicesDirPath}`);
      }
      for (const file of sliceFiles) {
        let slice;
        try {
          slice = JSON.parse(fs.readFileSync(path.join(slicesDirPath, file), 'utf8'));
        } catch (error) {
          throw new Error(`cannot read crawler slice ${file}`, { cause: error });
        }
        if (!slice || typeof slice !== 'object' || Array.isArray(slice) || !Array.isArray(slice.jobs)) {
          throw new Error(`invalid crawler slice shape in ${file}`);
        }
        // The slices also hold agency jobs held out of publication until their
        // titles are translated; the assembled data/jobs.json never does.
        jobs.push(...excludeHeldFromPublication(slice.jobs));
      }
      console.warn(`⚠️  data/jobs.json unavailable (${primaryError.message}) — loaded ${jobs.length} jobs from ${sliceFiles.length} crawler slices`);
    } catch (fallbackError) {
      throw new Error(
        `Local jobs load incomplete: jobs.json failed (${primaryError.message}); crawler-slice fallback failed (${fallbackError.message})`,
        { cause: fallbackError },
      );
    }
  }

  try {
    jobStats = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
  } catch {
    // stats are optional
  }

  // Drop test/dev fixture jobs so a local jobs.json fixture can never leak
  // a "Fixture Corp SA" link into a real subscriber send.
  jobs = filterFixtureJobs(jobs, 'send-newsletter');

  return { jobs, jobStats };
}

/**
 * Scan final HTML for job URLs and replace broken ones (slug not in validSlugs)
 * with the generic job board URL. Prevents 404s in sent newsletters.
 */
function sanitizeJobUrls(html, validSlugs) {
  if (!validSlugs || validSlugs.size === 0) return html;

  // Match every canton-aware job board section, any locale (not just TI —
  // see the matchJobsForSubscriber fix in newsletter-content.mjs). The
  // alternation MUST stay in its own non-capturing group before the
  // `-[a-z][a-z-]*` slug suffix — otherwise the suffix binds only to the
  // LAST alternative and every prefix but one silently stops matching.
  const boardSegment = `(?:${JOB_BOARD_SECTION_PREFIX_SOURCE})-[a-z][a-z-]*`;
  const re = new RegExp(`href="([^"]*\\/(${boardSegment})\\/([^/"?#]+)\\/?[^"]*)"`, 'g');

  return html.replace(re, (fullMatch, fullUrl, board, slug) => {
    // Strip query params and trailing slash from slug for comparison
    const cleanSlug = slug.replace(/\/$/, '');
    // Company-hub pages (azienda-/company-/unternehmen-/entreprise-* per locale)
    // are valid — don't strip them (they aren't in the job validSlugs set).
    if (isCompanyHubSlug(cleanSlug)) return fullMatch;
    if (validSlugs.has(cleanSlug)) return fullMatch;

    console.warn(`⚠️  Broken job URL removed from newsletter: ${cleanSlug}`);
    const prefix = fullUrl.split(`/${board}/`)[0];
    return `href="${prefix}/${board}/"`;
  });
}

function buildJobContextIndex(jobs) {
  const index = new Map();
  const add = (slug, job) => {
    if (slug && !index.has(slug)) index.set(slug, job);
  };
  for (const job of jobs || []) {
    add(job.slug, job);
    for (const slug of Object.values(job.slugByLocale || {})) add(slug, job);
    for (const slug of job.previousSlugs || []) add(slug, job);
    for (const slugs of Object.values(job.previousSlugsByLocale || {})) {
      if (Array.isArray(slugs)) for (const slug of slugs) add(slug, job);
    }
  }
  return index;
}

function enrichSubscriberJobContext(subscriber, jobIndex) {
  // Resolve the source job from the saved slug, falling back to the slug the
  // backfill recovered (scripts/backfill-newsletter-job-context.mjs) for
  // subscribers whose original job_slug expired or was never captured.
  const savedSlug = subscriber?.job_slug || subscriber?.job_context_backfill_slug;
  const sourceJob = savedSlug ? jobIndex.get(savedSlug) : null;
  if (!sourceJob) return subscriber;
  return {
    ...subscriber,
    job_company: subscriber.job_company || sourceJob.company || null,
    job_location: subscriber.job_location || sourceJob.location || sourceJob.addressLocality || null,
    job_category: subscriber.job_category || sourceJob.category || sourceJob.sector || null,
    sourceJob,
  };
}

// ─── Subscriber fetching ────────────────────────────────────

// Shared source of truth (services/emailSuppression.mjs) so all senders agree.
const EXCLUDED_STATUSES = NEWSLETTER_EXCLUDED_STATUSES;

/**
 * Resolve the single-address target of --test / --dry-run.
 *
 * Three outcomes, kept apart deliberately. `--test` may legitimately fall back
 * to a synthetic profile for an address that has NO document — the owner's own
 * mailbox, a seed address — but it must NOT fall back for an address whose
 * document exists and fails the suppression checks below: that fallback would
 * bypass an explicit unsubscribe or hard stop.
 *
 * @param {string} email
 * @returns {Promise<{subscriber: object|null, refusal: string|null}>}
 *   `refusal` is null when the address simply has no document.
 */
async function fetchTargetSubscriber(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { subscriber: null, refusal: 'not a parseable address' };
  const doc = await db.collection('newsletter_subscribers').doc(normalized).get();
  if (!doc.exists) return { subscriber: null, refusal: null };
  const row = doc.data() || {};
  // Legacy rows sometimes have no usable `email` field even though the
  // document id is the normalized address. Do not turn that storage-shape
  // defect into a delivery exclusion.
  const rowForSend = normalizeEmailAddress(row.email) ? row : { ...row, email: normalized };
  const status = (rowForSend.status || '').toLowerCase();
  if (EXCLUDED_STATUSES.has(status)) return { subscriber: null, refusal: `status '${status}' is excluded` };
  if (isCrossChannelStop(rowForSend)) return { subscriber: null, refusal: 'global email stop or hard address suppression' };
  // Shared predicate for the explicit newsletter opt-out (#5711): the stamp is now
  // append-only — a re-subscription no longer deletes it — so "carries a stamp"
  // would mean "was never mailable again", including for the people who
  // explicitly asked to come back. What lifts it is a STRICTLY LATER
  // `resubscribed_at`, which only the explicit re-opt-in paths write.
  //
  // This is orthogonal to the registration basis: it answers "did they leave?".
  if (isNewsletterOptOutBinding(rowForSend)) return { subscriber: null, refusal: 'unsubscribed' };
  // A profile-only document (a sign-in, no status/terms/consent) exists but is
  // not a subscription: refuse it rather than fall back to the synthetic
  // profile, which would mail exactly the row the bulk path excludes.
  if (!hasSubscriptionBasis(rowForSend)) return { subscriber: null, refusal: 'no subscription basis (profile-only document)' };
  return { subscriber: subscriberFromFirestoreRow(rowForSend), refusal: null };
}

async function fetchSubscribers({ docs: providedDocs = null, computeGlobalHour = true, label = 'full scan', recordSnapshots = true } = {}) {
  const subscribers = new Map();
  // Document ids behind the audience, in document-id order: what a campaign freezes.
  const eligibleIdBySubscriberEmail = new Map();
  if (recordSnapshots) subscriberSnapshots.clear();
  // Taken BEFORE the read: a document written while the scan runs is covered by the
  // delta of a later resume (which also looks a little before this instant).
  const scanStartedAt = new Date();
  let scanComplete = false;
  // Raw rows feed the site-wide preferred-hour fallback (#3798) — the
  // projected subscriber objects still carry preferredSendHourUtc/
  // preferredSendSampleCount, but computeGlobalPreferredHour reads the
  // Firestore field names directly off the row, so keep the rows around too.
  const rawRows = [];
  let excludedNoBasis = 0;
  let scannedRows = 0;
  let excludedStatus = 0;
  const excludedStatusBy = {};
  let excludedCrossChannel = 0;
  let excludedNewsletterOptOut = 0;
  let excludedMalformed = 0;
  try {
    // Every non-excluded subscriber is eligible here, including pending rows
    // and rows without a confirmation proof. The delivery stops are the
    // newsletter opt-out/status, cross-channel hard stop, malformed address
    // and a row with no subscription basis at all (hasSubscriptionBasis).
    // `docs` (frozen audience + delta, scripts/lib/newsletter-audience-freeze.mjs) goes
    // through the very same predicate below: consent and suppression are judged by one
    // piece of code on every route.
    const sourceDocs = providedDocs ?? (await db.collection('newsletter_subscribers').get()).docs;
    scanComplete = sourceDocs.length > 0;
    sourceDocs.forEach((d) => {
      if (d.id === '_meta_') return;
      scannedRows++;
      const row = d.data() || {};
      // The document id is the canonical key for this collection. Older rows
      // can omit `email` (or retain a name-only malformed value), so use the
      // id before deciding that the address is unusable. This keeps a storage
      // shape defect from silently cutting the bulk audience.
      const rowForSend = normalizeEmailAddress(row.email) ? row : { ...row, email: d.id };
      if (!normalizeEmailAddress(rowForSend.email)) { excludedMalformed++; return; }
      const status = (rowForSend.status || '').toLowerCase();
      if (EXCLUDED_STATUSES.has(status)) {
        excludedStatus++;
        excludedStatusBy[status || '(missing)'] = (excludedStatusBy[status || '(missing)'] || 0) + 1;
        return;
      }
      if (isCrossChannelStop(rowForSend)) { excludedCrossChannel++; return; }
      // Belt-and-suspenders: also exclude on the opt-out STAMPS, not just the
      // status (frontend handler bug backfill). Same shared predicate as
      // fetchTargetSubscriber above — a stamp superseded by a strictly later
      // explicit re-opt-in is not binding (#5711).
      if (isNewsletterOptOutBinding(rowForSend)) { excludedNewsletterOptOut++; return; }
      // Profile-only rows written by a generic sign-in since #8341 carry no
      // status, terms, consent or confirmation: no relationship, no mail. The
      // #8754 policy (terms, no proof) is unchanged for every other row.
      if (!hasSubscriptionBasis(rowForSend)) { excludedNoBasis++; return; }
      rawRows.push(rowForSend);
      // The state this scan saw, for the send phase's batch precondition (see
      // scripts/lib/newsletter-batch-bookkeeping.mjs): the score is derived from it
      // and the write only lands if the document has not changed since.
      if (recordSnapshots && d.updateTime) subscriberSnapshots.set(d.id, { data: rowForSend, updateTime: d.updateTime });
      // Pass the RAW row.email so subscriberFromFirestoreRow can harvest a
      // "Name <addr>" display name; it strips the wrapper internally and
      // returns the bare address on subscriber.email.
      const subscriber = subscriberFromFirestoreRow(rowForSend);
      if (subscriber) {
        subscribers.set(subscriber.email, subscriber);
        eligibleIdBySubscriberEmail.set(subscriber.email, d.id);
      }
    });
  } catch (e) {
    console.warn('\u26a0\ufe0f Subscriber fetch failed:', e.message);
  }

  console.log(`\ud83d\udc65 Subscribers eligible (${label}): ${subscribers.size}/${scannedRows} (excludedStatus ${excludedStatus}, statusBy ${JSON.stringify(excludedStatusBy)}, crossChannelStop ${excludedCrossChannel}, newsletterOptOut ${excludedNewsletterOptOut}, excludedNoBasis ${excludedNoBasis}, malformed ${excludedMalformed})`);

  // user_profiles collection removed — all subscriber data is in newsletter_subscribers

  const prioritized = prioritizeSubscribers([...subscribers.values()]);
  // Attach the site-wide preferred-hour aggregate as a property on the array
  // (same idiom as pickFeaturedArticle's getArticle.articleId/persistRotation)
  // so callers that only care about the subscriber list are unaffected.
  prioritized.globalPreferredHour = computeGlobalHour
    ? computeGlobalPreferredHour(rawRows)
    : { hourUtc: null, sampleUsers: 0 };
  // What a first run freezes (and only a scan that actually read documents may).
  prioritized.eligibleDocIds = [...eligibleIdBySubscriberEmail.values()];
  prioritized.scanStartedAt = scanStartedAt;
  prioritized.scanComplete = scanComplete;
  return prioritized;
}


/**
 * The send audience of this run (perf-plan email senders, point 2). `full` is the
 * scan of every run as before; `shadow` (default) lets the full scan decide and
 * compares it with the frozen audience plus delta on resumes; `frozen` lets the
 * frozen audience decide, falling back to the full scan on any error. See
 * scripts/lib/newsletter-audience-freeze.mjs.
 *
 * @param {string} campaignId
 * @param {Set<string>} attempted normalized addresses that already have a send or a receipt
 */
export async function resolveSendAudience(campaignId, attempted, {
  mode = resolveAudienceScanMode(process.env.NEWSLETTER_AUDIENCE_SCAN_MODE),
  metrics = newsletterMetrics,
  log = (line) => console.log(line),
  warn = (line) => console.warn(line),
} = {}) {
  metrics.set('audienceScanMode', mode);
  if (mode === 'full' || !db) {
    metrics.set('audienceSource', 'full');
    return fetchSubscribers();
  }

  let frozen = null;
  try {
    frozen = await loadFrozenAudience(db, campaignId, { warn });
  } catch (error) {
    metrics.count('audienceFrozenLoadError');
    warn(`   ⚠️  frozen audience unreadable (${String(error?.message || error).slice(0, 120)}) — full scan decides`);
  }

  if (!frozen) {
    // First run of the campaign (or nothing usable): the full scan decides and its
    // result is frozen for the resumes. A failed freeze costs only the saving.
    metrics.set('audienceSource', 'full-first-run');
    const audience = await fetchSubscribers();
    if (audience.scanComplete && audience.eligibleDocIds.length > 0) {
      try {
        const saved = await saveFrozenAudience(db, campaignId, {
          docIds: audience.eligibleDocIds,
          snapshotAt: audience.scanStartedAt,
          globalPreferredHour: audience.globalPreferredHour,
        });
        metrics.set('audienceFrozenSize', saved.total);
        metrics.count(saved.saved ? 'audienceFrozenSaved' : 'audienceFrozenAlreadyThere');
        log(`🧊 Frozen audience for ${campaignId}: ${saved.total} subscriber(s) in ${saved.pages} page(s)${saved.saved ? '' : ' (already present, kept)'}`);
      } catch (error) {
        metrics.count('audienceFrozenSaveError');
        warn(`   ⚠️  frozen audience not saved (${String(error?.message || error).slice(0, 120)}) — resumes will rescan`);
      }
    }
    return audience;
  }

  const fromFrozen = async ({ recordSnapshots }) => {
    const isAttempted = (docId) => attempted.has(normalizeEmail(docId));
    const resolved = await resolveFrozenAudienceDocs({ db, frozen, isAttempted });
    metrics.set('audienceFrozenSize', frozen.total);
    metrics.set('audienceResidualReads', resolved.readCount);
    metrics.set('audienceDeltaDocs', resolved.deltaCount);
    const audience = await fetchSubscribers({
      docs: resolved.docs,
      computeGlobalHour: false,
      label: 'frozen audience + delta',
      recordSnapshots,
    });
    audience.globalPreferredHour = frozen.globalPreferredHour;
    return { audience, resolved };
  };

  if (mode === 'frozen') {
    try {
      const { audience, resolved } = await fromFrozen({ recordSnapshots: true });
      metrics.set('audienceSource', 'frozen');
      audience.audienceSource = 'frozen';
      log(`🧊 Audience from the frozen set: ${resolved.residualCount} residual(s) re-read, ${resolved.deltaCount} new/changed since the snapshot, ${audience.length} eligible`);
      return audience;
    } catch (error) {
      metrics.count('audienceFrozenFallback');
      warn(`   ⚠️  frozen audience unusable (${String(error?.message || error).slice(0, 120)}) — falling back to the full scan`);
      metrics.set('audienceSource', 'full-fallback');
      return fetchSubscribers();
    }
  }

  // shadow: the full scan decides; the frozen path is computed and compared.
  metrics.set('audienceSource', 'full-shadow');
  const full = await fetchSubscribers();
  try {
    // A scan that read nothing (a failed fetch) is not a baseline to compare against.
    if (!full.scanComplete) throw new Error('the full scan returned no documents');
    const fullUnattempted = filterUnsentSubscribers(full, attempted);
    const idOf = (subscriber) => normalizeEmail(subscriber.email);
    const { audience: shadow, resolved } = await fromFrozen({ recordSnapshots: false });
    const comparison = compareAudiences(fullUnattempted.map(idOf), shadow.map(idOf));
    metrics.set('audienceShadowMismatch', comparison.mismatch);
    metrics.set('audienceShadowOnlyFull', comparison.onlyFull);
    metrics.set('audienceShadowOnlyFrozen', comparison.onlyFrozen);
    log(`🧊 Audience shadow: full ${comparison.fullSize} vs frozen+delta ${comparison.frozenSize} unattempted (${resolved.residualCount} residual re-read, ${resolved.deltaCount} delta) — mismatch ${comparison.mismatch} (onlyFull ${comparison.onlyFull}, onlyFrozen ${comparison.onlyFrozen}); hashes ${comparison.fullHash.slice(0, 12)}/${comparison.frozenHash.slice(0, 12)}`);
    if (comparison.mismatch > 0) {
      warn(`   ⚠️  audience shadow mismatch ${comparison.mismatch}: id hashes only in full [${comparison.sampleOnlyFull.join(',')}], only in frozen [${comparison.sampleOnlyFrozen.join(',')}]`);
    }
  } catch (error) {
    metrics.count('audienceShadowError');
    warn(`   ⚠️  audience shadow comparison failed (${String(error?.message || error).slice(0, 120)}) — the full scan decides`);
  }
  return full;
}

// ─── Email headers ──────────────────────────────────────────

function makeMailtoUnsubscribe(email) {
  const local = (FROM_EMAIL.match(/<([^>]+)>/)?.[1] || FROM_EMAIL).trim();
  const to = local || 'newsletter@frontaliereticino.ch';
  const subject = encodeURIComponent(`Unsubscribe ${NEWSLETTER_UNSUBSCRIBE_LABEL}`);
  const body = encodeURIComponent(`Please unsubscribe ${email} from ${NEWSLETTER_UNSUBSCRIBE_LABEL}.`);
  return `mailto:${to}?subject=${subject}&body=${body}`;
}

function buildEmailHeaders(email, campaign) {
  const campaignKey = slugifyHeaderValue(campaign);
  const emailKey = Buffer.from(String(email).toLowerCase()).toString('hex').slice(0, 24);
  return {
    'List-Unsubscribe': `<${makeOneClickUnsubscribeUrl(email)}>, <${makeMailtoUnsubscribe(email)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    // Keep the stable list identifier while using the new neutral display label.
    'List-ID': `${NEWSLETTER_UNSUBSCRIBE_LABEL} <weekly.frontaliereticino.ch>`,
    'Feedback-ID': `${campaignKey}:frontaliere-weekly:frontaliere-ticino`,
    'X-Entity-Ref-ID': `${campaignKey}-${emailKey}`,
    'X-Campaign-Id': campaign,
    'X-Auto-Response-Suppress': 'OOF, AutoReply',
  };
}

// ─── Campaign Resume Tracking ───────────────────────────────

/**
 * The resume log — read, append, chunking — lives in
 * scripts/lib/campaignResumeLog.mjs, shared with the daily brief. Both channels
 * had grown their own copy of the same three lines, and both copies carried the
 * same two defects: one array in one 1 MiB document (this log accumulates a
 * whole week of daily resume runs), and marking only after the send loop, so a
 * crash partway through left the run unrecorded and the retry re-sent to
 * everyone already served. Fixed once, in one place (#5415 §3.6, AGENTS.md #6).
 *
 * `sentEmails` is the field name already written into live campaign documents
 * on this channel — the brief's is `emails`. Unifying the spelling would orphan
 * whatever campaign is in flight when this ships.
 */
const RESUME_LOG_FIELD = 'sentEmails';
const STALE_DELIVERY_INTENT_MS = 60 * 60 * 1000;
const resumeLogOpts = (campaignId) => ({
  campaignId,
  field: RESUME_LOG_FIELD,
  ambiguousField: 'ambiguousEmails',
  extraFields: { lastRunAt: new Date(), updatedAt: new Date() },
});

function timestampMillis(value) {
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

let campaignResumeLookupKnown = true;
async function fetchAlreadySent(campaignId) {
  if (!db) {
    campaignResumeLookupKnown = false;
    return {
      sent: new Set(),
      ambiguous: new Set(),
      attempted: new Set(),
      staleIntentSummary: { count: 0, oldestAgeHours: 0, providers: {} },
    };
  }
  try {
    const resume = await fetchCampaignAlreadySent(db, resumeLogOpts(campaignId));
    // Resume = the resume log + only the NON-TERMINAL receipts (perf-plan email
    // senders, C6). The per-email claim before the provider stays the guarantee
    // against a second send; see scripts/lib/newsletter-resume-receipts.mjs.
    const receiptSnapshot = await loadResumeReceipts(db, campaignId, {
      mode: resolveResumeReceiptScan(process.env.NEWSLETTER_RESUME_RECEIPT_SCAN),
      metrics: newsletterMetrics,
    });
    const receiptSent = new Set();
    const receiptAmbiguous = new Set();
    const legacyOperatorEmails = new Set();
    const staleIntentSummary = { count: 0, oldestAgeHours: 0, providers: {} };
    const nowMs = Date.now();
    for (const doc of receiptSnapshot.docs) {
      let data = doc.data() || {};
      const email = normalizeEmail(data.email || doc.ref.parent.parent?.id);
      if (!email) continue;
      let status = typeof data.delivery_status === 'string' ? data.delivery_status : '';
      let attemptedAtMs = timestampMillis(data.attempted_at);
      const staleInFlight = status === 'in_flight'
        && attemptedAtMs !== null
        && nowMs - attemptedAtMs >= STALE_DELIVERY_INTENT_MS;
      if (staleInFlight) {
        const attemptId = data.delivery_attempt_id || null;
        const reaperResult = await db.runTransaction(async (transaction) => {
          const latestSnapshot = await transaction.get(doc.ref);
          const latest = latestSnapshot.data() || {};
          if (!latestSnapshot.exists
            || latest.delivery_status !== 'in_flight'
            || latest.message_id || latest.sent_at || latest.delivered_at
            || (latest.delivery_attempt_id || null) !== attemptId
            || timestampMillis(latest.attempted_at) !== attemptedAtMs
            || nowMs - attemptedAtMs < STALE_DELIVERY_INTENT_MS) {
            return { quarantined: false, data: latestSnapshot.exists ? latest : {} };
          }
          transaction.set(doc.ref, {
            delivery_status: 'unknown',
            quarantine_reason: 'stale_in_flight',
            quarantined_at: new Date(nowMs),
            updated_at: new Date(nowMs),
          }, { merge: true });
          return {
            quarantined: true,
            data: { ...latest, delivery_status: 'unknown', quarantine_reason: 'stale_in_flight' },
          };
        });
        // Classify the transaction's fresh snapshot when another sender or
        // webhook changed the receipt. Skipping it could omit an accepted send
        // from this resume and allow a duplicate.
        data = reaperResult.data;
        status = typeof data.delivery_status === 'string' ? data.delivery_status : '';
        attemptedAtMs = timestampMillis(data.attempted_at);
      }
      const staleAgeMs = data.quarantine_reason === 'stale_in_flight'
        && status === 'unknown'
        && attemptedAtMs !== null
        ? Math.max(0, nowMs - attemptedAtMs)
        : 0;
      if (staleAgeMs >= STALE_DELIVERY_INTENT_MS) {
        staleIntentSummary.count += 1;
        staleIntentSummary.oldestAgeHours = Math.max(
          staleIntentSummary.oldestAgeHours,
          Math.floor(staleAgeMs / (60 * 60 * 1000)),
        );
        const provider = data.attempted_provider || data.provider || 'unknown';
        staleIntentSummary.providers[provider] = (staleIntentSummary.providers[provider] || 0) + 1;
      }
      if (data.is_operator_verification === true) {
        // Legacy QA and production sends shared one campaign/recipient receipt.
        // A QA write could overwrite the flag on a real production receipt, so
        // treat the entire record as ambiguous until reconciled. New QA sends
        // use a separate campaign id. Keep the resume and receipt counts disjoint.
        legacyOperatorEmails.add(email);
        receiptAmbiguous.add(email);
        continue;
      }
      // Provider evidence wins over a stale status. A webhook may add a
      // message id or send/deliver timestamp after the process died, while
      // leaving its original `in_flight`/`unknown` status untouched.
      if (status === 'accepted' || status === 'delivered'
        || data.message_id || data.sent_at || data.delivered_at) {
        receiptSent.add(email);
      } else if (status === 'retryable_failed') {
        continue;
      } else if (['pending', 'in_flight', 'unknown'].includes(status)) {
        receiptAmbiguous.add(email);
      } else if (status) {
        // Legacy provider statuses such as bounce/failed are still evidence
        // that this campaign reached the provider; never blindly resend them.
        receiptAmbiguous.add(email);
      }
    }
    const sent = new Set([
      ...[...resume.sent].map(normalizeEmail).filter((email) => email && !legacyOperatorEmails.has(email)),
      ...[...receiptSent].filter((email) => !legacyOperatorEmails.has(email)),
    ]);
    const ambiguous = new Set([
      ...[...resume.ambiguous].map(normalizeEmail).filter(Boolean),
      ...receiptAmbiguous,
    ]);
    // A durable provider acknowledgement can coexist with an older campaign
    // quarantine entry after a webhook arrives. Resolve that overlap here so
    // resume counts and status reports reflect the strongest evidence.
    for (const email of sent) ambiguous.delete(email);
    const attempted = new Set([...sent, ...ambiguous]);
    campaignResumeLookupKnown = true;
    return { sent, ambiguous, attempted, chunkSizes: resume.chunkSizes, staleIntentSummary };
  } catch (e) {
    campaignResumeLookupKnown = false;
    console.warn('\u26a0\ufe0f Campaign resume fetch failed:', e?.message);
    return {
      sent: new Set(),
      ambiguous: new Set(),
      attempted: new Set(),
      chunkSizes: [],
      staleIntentSummary: { count: 0, oldestAgeHours: 0, providers: {} },
    };
  }
}

/**
 * Remove recipients already recorded for this campaign before doing any
 * per-recipient work (job matching, AI, or HTML assembly).
 *
 * The resume filter used to run only after all of that work, which made a
 * continuation run rebuild thousands of emails just to send the small tail.
 */
export function filterUnsentSubscribers(subscribers, alreadySent) {
  const sent = new Set([...alreadySent].map((email) => normalizeEmail(email)));
  return subscribers.filter((subscriber) => {
    const email = normalizeEmail(subscriber?.email);
    return email && !sent.has(email);
  });
}

/**
 * Keep only the recipients this run is allowed to send to, BEFORE any
 * per-recipient work (job matching, cohort grouping, AI briefings, HTML).
 *
 * The daily cap used to be applied only after Phase 1-5 had built an email for
 * every unsent subscriber: run 35075707530 (2026-09-16) generated AI briefings
 * for 7126 subscribers / 3441 cohorts (Phase 2 = 85 min) and then sent 3833.
 * The other 3293 were thrown away and rebuilt, with fresh AI calls, by the
 * next daily run of the same `weekly_{monday}` campaign.
 *
 * Same order, same limit as the post-assembly cap (`slice(0, limit)` on the
 * subscriber-ordered email list), so the recipients chosen are identical: the
 * cap was already a prefix of this list. A cohort's representative subscriber
 * (its first member) is also unchanged, because the prefix keeps the first
 * occurrence of every cohort that survives.
 */
export function capSubscribersToDailyLimit(subscribers, limit) {
  if (!Number.isFinite(limit) || limit < 0 || subscribers.length <= limit) {
    return { kept: subscribers, deferred: 0 };
  }
  return { kept: subscribers.slice(0, limit), deferred: subscribers.length - limit };
}

// ─── Subject A/B auto-promotion ─────────────────────────────
// The four-arm experiment must remain a clean 25/25/25/25 split while it is
// collecting evidence. Promotion is therefore explicit opt-in
// (NEWSLETTER_AB_AUTOPROMOTE=true), not an implicit side effect of a send.
// When enabled, pickWinner still requires enough data and corrected
// significance before the epsilon-greedy bias can start.
const AB_AUTOPROMOTE = process.env.NEWSLETTER_AB_AUTOPROMOTE === 'true';
const AB_PROMOTE_LOOKBACK = Math.max(1, intFromEnv('NEWSLETTER_AB_LOOKBACK', 2));

/**
 * Resolve auto-promotion winners for this campaign by pooling the previous
 * `AB_PROMOTE_LOOKBACK` campaigns. Returns a per-provider winner map plus a
 * global fallback: the send pipeline promotes `byProvider[p] ?? global` for the
 * provider that actually sends. Never throws → failure = no promotion.
 *
 * @returns {Promise<{byProvider:Record<string,string|null>, global:string|null}>}
 */
async function resolveWinnersForCampaign(database, campaignId, { persist = false } = {}) {
  if (!AB_AUTOPROMOTE || !database) return { byProvider: {}, global: null };
  try {
    const ids = previousCampaignIds(campaignId, AB_PROMOTE_LOOKBACK);
    const { pooledCells, source } = await loadPooledCampaignVariantTotals(database, campaignId, ids, { persist });
    const configuredVariants = listVariantIds();
    const observedVariants = new Set(Object.values(pooledCells).flatMap((variants) => Object.keys(variants || {})));
    const missingVariants = configuredVariants.filter((variant) => !observedVariants.has(variant));
    if (missingVariants.length) {
      console.log(`⚖️  Auto-promote: even split (new arm set not fully observed; missing ${missingVariants.join(', ')}; source: ${source})`);
      return { byProvider: {}, global: null };
    }
    const { byProvider, global } = resolveWinnersByProvider(pooledCells);
    const perProvider = Object.entries(byProvider).filter(([, w]) => w).map(([p, w]) => `${p}:${w}`);
    if (global || perProvider.length) {
      console.log(`🏆 Auto-promote (ε=${DEFAULT_EPSILON}) from last ${ids.length} campaign(s): global=${global || 'none'}${perProvider.length ? `, per-provider=${perProvider.join(',')}` : ''} (source: ${source})`);
    } else {
      console.log(`⚖️  Auto-promote: even split (no significant winner yet; source: ${source})`);
    }
    return { byProvider, global };
  } catch (e) {
    console.warn('⚠️ Auto-promote skipped:', e?.message);
    return { byProvider: {}, global: null };
  }
}

// ─── Resend API ─────────────────────────────────────────────

/**
 * The `in_flight` intent written BEFORE the provider call. Pure: the per-email
 * transaction below and the batch bookkeeper (scripts/lib/newsletter-batch-bookkeeping.mjs)
 * write exactly the same document, so the two paths cannot drift.
 */
function buildDeliveryIntentFields(item, provider, attemptId, at = new Date()) {
  const email = normalizeEmail(item?.recipient?.email);
  const campaignId = item?.meta?.campaignId;
  return {
    email,
    campaign_id: campaignId,
    locale: nlNormLocale(item.recipient.locale),
    source_channel: item.recipient.sourceChannel || null,
    provider,
    attempted_provider: provider,
    delivery_status: 'in_flight',
    delivery_attempt_id: attemptId,
    discovery_article_id: item.meta.discoveryArticleId || null,
    discovery_provider: item.meta.discoveryProvider || null,
    discovery_commit: item.meta.discoveryCommit || null,
    is_operator_verification: item.meta.isOperatorVerification ?? false,
    attempted_at: at,
    updated_at: at,
  };
}

/** Receipt document of one recipient and campaign; throws when the identity is unstable. */
function deliveryReceiptRef(database, item) {
  const email = normalizeEmail(item?.recipient?.email);
  const campaignId = item?.meta?.campaignId;
  if (!email || typeof campaignId !== 'string' || !campaignId) {
    throw new Error('Newsletter delivery intent is missing its stable recipient or campaign id.');
  }
  return database.collection('newsletter_subscribers').doc(email)
    .collection('campaign_deliveries').doc(buildDeliveryDocId(campaignId, email));
}

export async function claimNewsletterDeliveryIntent(item, provider, attemptId) {
  if (!db) throw new Error('Firestore is required to claim a newsletter delivery.');
  const email = normalizeEmail(item?.recipient?.email);
  const campaignId = item?.meta?.campaignId;
  if (!email || typeof campaignId !== 'string' || !campaignId) {
    throw new Error('Newsletter delivery intent is missing its stable recipient or campaign id.');
  }
  const deliveryRef = db.collection('newsletter_subscribers').doc(email)
    .collection('campaign_deliveries').doc(buildDeliveryDocId(campaignId, email));
  try {
    return await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(deliveryRef);
      const previous = snapshot.data() || {};
      const status = typeof previous.delivery_status === 'string' ? previous.delivery_status : '';
      const alreadyAttempted = snapshot.exists
        && status !== 'retryable_failed'
        && (status || previous.message_id || previous.sent_at || previous.delivered_at || previous.attempted_at);
      if (alreadyAttempted) {
        // A provider fallback within this same cascade reuses its durable intent.
        if (previous.delivery_attempt_id === attemptId && ['pending', 'in_flight'].includes(status)) {
          transaction.set(deliveryRef, {
            provider,
            attempted_provider: provider,
            updated_at: new Date(),
          }, { merge: true });
          return true;
        }
        return false;
      }
      transaction.set(deliveryRef, buildDeliveryIntentFields(item, provider, attemptId), { merge: true });
      return true;
    });
  } catch (error) {
    throw new Error('Could not persist newsletter delivery intent before provider send.', { cause: error });
  }
}

/**
 * Fields of the per-recipient receipt after the provider accepted the message.
 * Pure over `previous` (the stored document): the per-email transaction feeds it
 * the document it just read, the batch bookkeeper the intent it wrote and whose
 * `lastUpdateTime` precondition still holds. Same function, same document.
 */
function buildDeliveryReceiptFields(previous, recipient, messageId, meta, at = new Date()) {
  const email = normalizeEmail(recipient.email);
  const locale = nlNormLocale(recipient.locale);
  return {
      email,
      campaign_id: meta.campaignId,
      message_id: messageId || previous.message_id || null,
      delivery_status: previous.delivery_status === 'delivered' ? 'delivered' : 'accepted',
      delivery_attempt_id: meta.deliveryAttemptId || previous.delivery_attempt_id || null,
      accepted_at: at,
      locale,
      source_channel: recipient.sourceChannel || null,
      location_interest: recipient.locationInterest || null,
      sector_interest: recipient.sectorInterest || null,
      // A/B subject test attribution — provider is authoritative here (every
      // cascade provider), variant/subject mirror the sent email so the
      // open-rate-by-provider×variant report has a self-contained send record.
      provider: meta.provider || previous.provider || null,
      discovery_article_id: meta.discoveryArticleId || previous.discovery_article_id || null,
      discovery_provider: meta.discoveryProvider || previous.discovery_provider || null,
      discovery_commit: meta.discoveryCommit || previous.discovery_commit || null,
      variant: meta.variant || null,
      subject: meta.subject || null,
      // Content segment (#4299) — engagement level x inferred interest, e.g.
      // "hot_jobs" / "digest" / "dormant". Powers the per-segment
      // open/click/GA4-sessions report (scripts/newsletter-ab-report.mjs).
      segment: meta.segment || null,
      // Per-user send-time (#3798): scheduled_for is the cascade's
      // authoritative scheduledFor (null when the provider doesn't support
      // scheduling, or the run didn't request it) — NOT the requested
      // scheduledAt, so this reflects what actually happened. sent_at below
      // stays the moment the API call was made, unchanged.
      scheduled_for: meta.scheduledFor ?? null,
      send_time_source: meta.sendTimeSource ?? null,
      // Operator QA send (mode==='test', single --target-email) — not real
      // subscriber traffic; report-send-hour-impact.mjs excludes these.
      is_operator_verification: meta.isOperatorVerification ?? false,
      ranking_delivery_id: meta.rankingDeliveryId || null,
      ranking_variant: meta.rankingVariant || null,
      // Lean manifest only: the full job objects stay in memory on
      // meta.rankingJobs for recordJobEmailImpressions.
      ranking_jobs: buildRankingJobsManifest(meta.rankingJobs),
      sent_at: at,
  };
}

export async function persistDelivery(recipient, messageId, meta, item = null) {
  if (!db) return;
  // Batch bookkeeping (perf-plan email senders, point 3): only for an item that went
  // through the cascade with the bookkeeper's intent; every other caller, and every
  // fallback, keeps the per-email transactions below.
  const bookkeeper = item ? activeBookkeeper : null;
  // This is the per-recipient receipt and dedupe authority. Failure must bubble
  // to the cascade; the preceding in_flight intent remains a retry blocker.
  if (bookkeeper) await bookkeeper.persistReceipt(item, recipient, messageId, meta);
  else await persistDeliveryReceiptTransaction(recipient, messageId, meta);
  try {
    if (bookkeeper && firestoreFieldValue) await bookkeeper.persistSubscriber(recipient);
    else await persistSubscriberSendTransaction(recipient);
  } catch (e) {
    // These secondary analytics/ref writes do not determine whether a delivery
    // was accepted. The durable receipt above already protects resume and keeps
    // article attribution available.
    console.warn('\u26a0\ufe0f Secondary delivery bookkeeping failed:', e?.message);
  }
}

/** The per-email receipt transaction: the batch bookkeeper's fallback. */
async function persistDeliveryReceiptTransaction(recipient, messageId, meta) {
  const email = normalizeEmail(recipient.email);
  const subRef = db.collection('newsletter_subscribers').doc(email);
  const deliveryDocId = buildDeliveryDocId(meta.campaignId, email);
  const deliveryRef = subRef.collection('campaign_deliveries').doc(deliveryDocId);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(deliveryRef);
    const previous = snapshot.data() || {};
    transaction.set(deliveryRef, buildDeliveryReceiptFields(previous, recipient, messageId, meta), { merge: true });
  });
}

/**
 * Subscriber-level counters of one accepted send: `send_count`, `last_sent_at`
 * and, when this run owns a freshly-resolved first name, `firstName` (only set
 * when the doc had none — subscriberFromFirestoreRow leaves firstNameToPersist
 * null otherwise — so it never clobbers a stored name).
 */
function buildSubscriberSendUpdate(recipient, at = new Date()) {
  const FieldValue = firestoreFieldValue;
  const subUpdate = {
    last_sent_at: at,
    send_count: FieldValue ? FieldValue.increment(1) : 1,
    updated_at: at,
  };
  if (recipient.firstNameToPersist) subUpdate.firstName = recipient.firstNameToPersist;
  return subUpdate;
}

/** Fields to write for a subscriber, computed on `current` (a snapshot the caller guarantees). */
function buildSubscriberSendFields(current, recipient, at = new Date()) {
  const FieldValue = firestoreFieldValue;
  if (!FieldValue) return null;
  const subUpdate = buildSubscriberSendUpdate(recipient, at);
  const scoreUpdate = buildEngagementScoreUpdate(current, FieldValue, {
    subscriberUpdate: subUpdate,
  });
  return { ...subUpdate, ...scoreUpdate };
}

/**
 * Subscriber-level counters (secondary write; the caller wraps it in try/catch).
 * The per-email transaction, and the batch bookkeeper's fallback.
 */
async function persistSubscriberSendTransaction(recipient) {
  const FieldValue = firestoreFieldValue;
  const email = normalizeEmail(recipient.email);
  const subRef = db.collection('newsletter_subscribers').doc(email);
  // The Maileroo lookup record (`maileroo_refs/{messageId}`) is NOT written
  // here any more (perf-plan email senders, C1): sendEmailCascade's wrapper
  // (scripts/lib/email-cascade.mjs, makeMailerooRefOnSent) already writes it,
  // with the same document id and equivalent fields (`email`, `campaign_id`
  // from the campaign_id tag, `is_job_alert: false`), right before this
  // `onSent` runs. A second write was a pure duplicate on ~11k sends.
  // Update subscriber-level counters
  const subUpdate = buildSubscriberSendUpdate(recipient);
  if (FieldValue) {
    // Keep the send counter and its derived score in the same parent write.
    // This sender is also a recovery path if an ESP webhook is lost.
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(subRef);
      const current = snapshot.exists ? (snapshot.data() || {}) : {};
      const scoreUpdate = buildEngagementScoreUpdate(current, FieldValue, {
        subscriberUpdate: subUpdate,
      });
      transaction.set(subRef, { ...subUpdate, ...scoreUpdate }, { merge: true });
    });
  } else {
    await subRef.set(subUpdate, { merge: true });
  }
}

async function persistAmbiguousDelivery(recipient, meta, provider, attemptId) {
  if (!db) return;
  const email = normalizeEmail(recipient.email);
  const deliveryDocId = buildDeliveryDocId(meta.campaignId, email);
  const deliveryRef = db.collection('newsletter_subscribers').doc(email)
    .collection('campaign_deliveries').doc(deliveryDocId);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(deliveryRef);
    const previous = snapshot.data() || {};
    const previousStatus = previous.delivery_status;
    const providerConfirmed = previous.message_id || previous.sent_at || previous.delivered_at;
    const deliveryStatus = previousStatus === 'delivered'
      ? 'delivered'
      : previousStatus === 'accepted' || providerConfirmed
        ? 'accepted'
        : 'unknown';
    transaction.set(deliveryRef, {
        email,
        campaign_id: meta.campaignId,
        locale: nlNormLocale(recipient.locale),
        source_channel: recipient.sourceChannel || null,
        provider: provider || previous.provider || null,
        discovery_article_id: previous.discovery_article_id || meta.discoveryArticleId || null,
        discovery_provider: previous.discovery_provider || meta.discoveryProvider || null,
        discovery_commit: previous.discovery_commit || meta.discoveryCommit || null,
        delivery_status: deliveryStatus,
        delivery_attempt_id: previous.delivery_attempt_id || attemptId || null,
        attempted_at: previous.attempted_at || new Date(),
        updated_at: new Date(),
    }, { merge: true });
  });
}

async function markRetryableDeliveryFailures(failures, attemptId) {
  if (!db) return;
  for (const failure of failures) {
    if (failure.ambiguousDelivery) continue;
    const email = normalizeEmail(failure.recipient?.email);
    const campaignId = failure.meta?.campaignId;
    if (!email || typeof campaignId !== 'string' || !campaignId) continue;
    const deliveryRef = db.collection('newsletter_subscribers').doc(email)
      .collection('campaign_deliveries').doc(buildDeliveryDocId(campaignId, email));
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(deliveryRef);
      const previous = snapshot.data() || {};
      if (!snapshot.exists || previous.delivery_attempt_id !== attemptId
        || previous.delivery_status !== 'in_flight') return;
      transaction.set(deliveryRef, {
        delivery_status: 'retryable_failed',
        failed_provider: failure.provider || null,
        failed_at: new Date(),
        updated_at: new Date(),
      }, { merge: true });
    });
  }
}

async function runNewsletterCascade(send, attemptId) {
  let result;
  try {
    result = await send();
  } catch (error) {
    await markRetryableDeliveryFailures(error?.partialResult?.failed || [], attemptId);
    throw error;
  }
  await markRetryableDeliveryFailures(result.failed, attemptId);
  return result;
}

/**
 * The batch bookkeeper wired to this sender's documents and its per-email
 * transactions (the fallback). Exported for tests.
 */
export function buildNewsletterBookkeeper({ warn = (line) => console.warn(line), metrics = newsletterMetrics } = {}) {
  return createNewsletterBookkeeper({
    getDb: async () => db,
    deliveryRefFor: (database, item) => deliveryReceiptRef(database, item),
    buildIntentFields: buildDeliveryIntentFields,
    claimTransaction: claimNewsletterDeliveryIntent,
    buildReceiptFields: buildDeliveryReceiptFields,
    receiptTransaction: persistDeliveryReceiptTransaction,
    subscriberRefFor: (database, recipient) => database.collection('newsletter_subscribers').doc(normalizeEmail(recipient.email)),
    subscriberSnapshotOf: (recipient) => subscriberSnapshots.get(normalizeEmail(recipient.email)) ?? null,
    buildSubscriberFields: buildSubscriberSendFields,
    subscriberTransaction: persistSubscriberSendTransaction,
    metrics,
    warn,
  });
}

const NEWSLETTER_SEND_THROTTLE = Object.freeze({
  delayMs: 100,
  adaptiveThrottle: Object.freeze({ stepMs: 100, maxDelayMs: 1000 }),
});

// Parallel sends. Run 35075707530 sent 3833 emails in 68 min at concurrency 1
// = 1.035 s/email, with the 100ms spacing never binding: the cost was one
// maileroo round-trip (~0.9 s) plus the per-recipient onSent bookkeeping, paid
// serially. Four workers overlap those waits (target >= 2.5 email/s). It is
// safe for dedup: each item is claimed once by the cascade queue, onSent
// (persistDelivery, resume.record) writes only that recipient's documents, and
// the resume log's arrayUnion is order-independent. Burst limits stay guarded
// by the adaptive throttle (429/5xx) plus BULK_PROVIDER_MIN_INTERVAL_MS floors
// for cloudflare/resend, passed at the call sites below.
const NEWSLETTER_SEND_CONCURRENCY = 4;

async function sendEmailBatch(emails, finalizeForProvider, onDelivered, onQuarantined, beforeProviderAttempt, deliveryAttemptId) {
  // After a per-provider subject swap, the final variant/subject live on the
  // payload (the source of truth for what was actually sent) — read them there
  // so the delivery record reflects the provider's variant.
  const persistSent = async (item, res) => {
    const variant = item.payload?.tags?.find((t) => t.name === 'variant')?.value || item.meta?.variant;
    const subject = item.payload?.subject || item.meta?.subject;
    // res.scheduledFor is the cascade's source of truth for what actually got
    // scheduled (#3798) — item.meta.sendTimeSource just carries WHY we asked
    // (personal/global), not whether the provider honored it.
    await persistDelivery(item.recipient, res.messageId, {
      ...item.meta,
      provider: res.provider,
      deliveryAttemptId,
      variant,
      subject,
      scheduledFor: res.scheduledFor ?? null,
    }, item);
    // Resume marking happens HERE, per confirmed send, not after the loop: a
    // crash partway through a multi-thousand-email run used to leave the whole
    // run unrecorded (#5415 §3.6).
    if (onDelivered) await onDelivered(normalizeEmail(item.recipient.email));
  };
  // Single provider mode: force a specific provider via cascade
  if (IS_SINGLE_PROVIDER) {
    console.log(`📧 Sending via ${EMAIL_PROVIDER} only (${emails.length} emails)`);
    const { sendEmailCascade, logProviderSummary, BULK_PROVIDER_MIN_INTERVAL_MS } = await import('./lib/email-cascade.mjs');
    const result = await runNewsletterCascade(() => sendEmailCascade(emails, {
      concurrency: NEWSLETTER_SEND_CONCURRENCY,
      ...NEWSLETTER_SEND_THROTTLE,
      providerMinIntervalMs: BULK_PROVIDER_MIN_INTERVAL_MS,
      forceProvider: EMAIL_PROVIDER,
      finalizeForProvider,
      beforeProviderAttempt,
      onSent: persistSent,
      onAmbiguous: onQuarantined
        ? (item, error) => onQuarantined(normalizeEmail(item.recipient.email), item, error)
        : undefined,
    }), deliveryAttemptId);
    logProviderSummary();
    return result;
  }
  // Cascade: multi-provider free tier (default)
  if (EMAIL_PROVIDER === 'cascade') {
    console.log(`📧 Sending via email cascade (${emails.length} emails)`);
    const { sendEmailCascade, logProviderSummary, BULK_PROVIDER_MIN_INTERVAL_MS } = await import('./lib/email-cascade.mjs');
    const result = await runNewsletterCascade(() => sendEmailCascade(emails, {
      concurrency: NEWSLETTER_SEND_CONCURRENCY,
      ...NEWSLETTER_SEND_THROTTLE,
      providerMinIntervalMs: BULK_PROVIDER_MIN_INTERVAL_MS,
      finalizeForProvider,
      beforeProviderAttempt,
      onSent: persistSent,
      onAmbiguous: onQuarantined
        ? (item, error) => onQuarantined(normalizeEmail(item.recipient.email), item, error)
        : undefined,
    }), deliveryAttemptId);
    logProviderSummary();
    return result;
  }
  // Any EMAIL_PROVIDER value must be 'cascade' or one of SINGLE_PROVIDERS —
  // anything else is a config typo, not a legacy fallback (resend folded into
  // SINGLE_PROVIDERS 2026-07-16, see comment above SINGLE_PROVIDERS).
  throw new Error(`Unknown EMAIL_PROVIDER: "${EMAIL_PROVIDER}" (expected "cascade" or one of ${SINGLE_PROVIDERS.join(', ')})`);
}

// ─── Issue number (real campaign count) ─────────────────────

async function getNextIssueNumber({ persist = false } = {}) {
  if (!db) return null;
  try {
    const data = await readMetaDoc();
    const current = data.issue_number || 0;
    const next = current + 1;
    if (persist) await writeMetaDoc({ issue_number: next });
    return next;
  } catch (e) {
    console.warn('\u26a0\ufe0f Issue number fetch failed:', e.message);
    return null;
  }
}

// ─── Log to Firestore ───────────────────────────────────────

const NEWSLETTER_KPI_TIME_ZONE = 'Europe/Rome';
const newsletterKpiDateFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: NEWSLETTER_KPI_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const newsletterInvocationCounters = {
  sent: 'sentInvocations',
  failed: 'failedInvocations',
  unknown: 'unknownInvocations',
};

function checkedNewsletterCounter(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid newsletter KPI counter');
  }
  return value;
}

export async function persistNewsletterInvocation(db, logRef, log, quarantinedThisRun) {
  const day = newsletterKpiDateFormat.format(log.sentAt);
  const dailyRef = db.collection('newsletter_daily_kpi').doc(day);
  if (!Object.hasOwn(newsletterInvocationCounters, log.status)) {
    throw new Error('Invalid newsletter invocation status');
  }
  const increments = {
    confirmedRecipientCount: checkedNewsletterCounter(log.recipientCount),
    unresolvedAcknowledgementCount: checkedNewsletterCounter(quarantinedThisRun),
    sentInvocations: 0,
    failedInvocations: 0,
    unknownInvocations: 0,
    [newsletterInvocationCounters[log.status]]: 1,
  };

  await db.runTransaction(async (transaction) => {
    // The immutable native log doubles as the deduplication marker.
    if ((await transaction.get(logRef)).exists) return;
    const snapshot = await transaction.get(dailyRef);
    const previous = snapshot.data();
    const identity = {
      schemaVersion: 1,
      day,
      timeZone: NEWSLETTER_KPI_TIME_ZONE,
      coverage: 'logged_invocations_only',
    };
    let throughAt = log.sentAt;
    if (snapshot.exists) {
      if (Object.entries(identity).some(([key, value]) => previous[key] !== value)) {
        throw new Error('Invalid newsletter KPI document');
      }
      const previousThroughAt = previous.throughAt?.toDate?.() ?? previous.throughAt;
      if (!(previousThroughAt instanceof Date) || !Number.isFinite(previousThroughAt.getTime())
          || newsletterKpiDateFormat.format(previousThroughAt) !== day) {
        throw new Error('Invalid newsletter KPI timestamp');
      }
      if (previousThroughAt > throughAt) throughAt = previousThroughAt;
    }
    const counters = Object.fromEntries(Object.entries(increments).map(([key, increment]) => [
      key,
      checkedNewsletterCounter((snapshot.exists ? checkedNewsletterCounter(previous[key]) : 0) + increment),
    ]));

    transaction.create(logRef, { ...log, quarantinedThisRun });
    // No document means evidence is unavailable. Best-effort logging cannot
    // establish zero sends or full coverage, even after the day closes.
    transaction.set(dailyRef, { ...identity, ...counters, throughAt });
  });
}

async function logSend(count, subject, status, { invocationId, quarantinedThisRun } = {}) {
  if (!db) return;
  try {
    // Store campaign log under newsletter_subscribers/_meta_/campaign_logs subcollection
    const metaRef = db.collection('newsletter_subscribers').doc('_meta_');
    const campaignLogs = metaRef.collection('campaign_logs');
    const log = {
      sentAt: new Date(),
      recipientCount: count,
      subject,
      status,
      version: 'v2-ai',
    };
    if (invocationId) {
      await persistNewsletterInvocation(db, campaignLogs.doc(invocationId), log, quarantinedThisRun);
    } else {
      await campaignLogs.add(log);
    }
    // Also update _meta_ doc with last send info for quick reads
    await metaRef.set({
      last_sent_at: new Date(),
      last_recipient_count: count,
      last_subject: subject,
      last_status: status,
    }, { merge: true });
  } catch (e) {
    console.warn('\u26a0\ufe0f Log send failed:', e.message);
  }
}

// ─── QA Gate ────────────────────────────────────────────────

/**
 * Verify that a passing QA report was produced today (UTC) before
 * allowing a production send. Exits with code 1 if the gate fails.
 *
 * Skipped when NEWSLETTER_SKIP_QA_GATE=true (CI emergency override only).
 */
/**
 * Inline QA validation — runs essential checks on the first generated email
 * before sending any. No external report file required.
 * Returns true if all checks pass.
 */
function inlineQaCheck(sampleHtml, subject) {
  const checks = [];
  const fail = (name, detail) => checks.push({ name, passed: false, detail });
  const pass = (name) => checks.push({ name, passed: true });

  // Subject line
  if (!subject || subject.length < 10) fail('subject_present', `Subject too short: "${subject}"`);
  else if (subject.length > 60) fail('subject_length', `Subject > 60 chars (${subject.length}): "${subject}"`);
  else if (subject.endsWith('...') || subject.endsWith('…')) fail('subject_truncated', `Subject appears truncated: "${subject}"`);
  else pass('subject_ok');

  // HTML structure
  if (!sampleHtml || sampleHtml.length < 500) fail('html_present', 'HTML body too short');
  else pass('html_present');

  // Unsubscribe link
  if (!sampleHtml.includes('unsubscribe')) fail('unsubscribe_link', 'Missing unsubscribe link');
  else pass('unsubscribe_link');

  // Exchange rate card
  if (!sampleHtml.includes('CHF') && !sampleHtml.includes('EUR')) fail('exchange_rate', 'Missing exchange rate');
  else pass('exchange_rate');

  // Job links (at least one job board link, any locale, any canton)
  if (!JOB_BOARD_SECTION_RX.test(sampleHtml)) fail('job_links', 'No job links found in HTML');
  else pass('job_links');

  // No raw template variables
  if (/\{\{[^}]+\}\}/.test(sampleHtml)) fail('no_template_vars', 'Unresolved {{template}} variables');
  else pass('no_template_vars');

  // Unsubscribe / autologin link integrity.
  //
  // This used to be `sampleHtml.includes('action=unsubscribe')` — a substring
  // test that asserts the TEXT is there and nothing else. It cannot see whether
  // the URL resolves, whether the endpoint answers, or whether the click does
  // anything, and the #5672/#5673 unsubscribe defect lived for months behind it
  // (issue #5682). auditEmailLinksStatic runs the real checks on the same
  // already-personalized body: an `?action=` link with no `ac` (the shape
  // App.tsx rejects with "Link non valido"), an unsigned unsubscribe URL,
  // half-wrapped autologin, a relative href, a body with no unsubscribe link of
  // either shape. Static only — it must not add network latency in front of a
  // send; the live half runs post-send in scripts/lib/email-cascade.mjs.
  //
  // Only the codes that mean "the recipient cannot unsubscribe" ABORT the send
  // — this gate calls process.exit(1) and blocking the whole weekly campaign on
  // a cosmetic link defect would be a worse outcome than sending it. Everything
  // else the audit finds is logged here and reported again, in full, by the
  // post-send audit in scripts/lib/email-cascade.mjs, which cannot block
  // anything because the message has already gone out.
  const BLOCKING_LINK_CODES = new Set([
    'spa_action_without_ac',
    'unsubscribe_missing',
    'unsigned_link',
    'authenticated_without_ac',
    'html_missing',
  ]);
  const linkAudit = auditEmailLinksStatic(sampleHtml, { channel: 'newsletter-weekly' });
  const linkErrors = linkAudit.findings.filter((f) => f.severity === 'error');
  const blocking = linkErrors.filter((f) => BLOCKING_LINK_CODES.has(f.code));
  for (const f of linkErrors.filter((f) => !BLOCKING_LINK_CODES.has(f.code))) {
    console.warn(`⚠️ link audit ${f.code}: ${f.detail}${f.url ? ` — ${f.url}` : ''}`);
  }
  if (blocking.length) {
    for (const f of blocking) fail(`links_${f.code}`, `${f.detail}${f.url ? ` — ${f.url}` : ''}`);
  } else {
    pass('unsubscribe_url');
  }

  // ── HTML well-formedness checks (scoped to editorial section only) ──

  // Check for unclosed <p> tags in the editorial section
  const editorialMatch = sampleHtml.match(/Parliamoci chiaro\.<\/div>([\s\S]*?)<div[^>]*font-style:\s*italic/i);
  if (editorialMatch) {
    const editorial = editorialMatch[1];
    const epOpen = (editorial.match(/<p[\s>]/gi) || []).length;
    const epClose = (editorial.match(/<\/p>/gi) || []).length;
    if (epOpen !== epClose) fail('html_p_editorial', `Editorial: ${epOpen} <p> open vs ${epClose} </p> close`);
    else pass('html_p_editorial');

    // Check editorial has inline styles on <p> tags
    const unstyledP = (editorial.match(/<p>/gi) || []).length;
    if (unstyledP > 0) fail('editorial_p_styles', `${unstyledP} <p> tag(s) without inline styles in editorial`);
    else pass('editorial_p_styles');

    // Check editorial minimum word count (catches truncated AI output)
    const editorialText = editorial.replace(/<[^>]+>/g, '').trim();
    const editorialWords = editorialText.split(/\s+/).filter(w => w.length > 0).length;
    if (editorialWords < 40) fail('editorial_length', `Editorial too short: ${editorialWords} words (min 40)`);
    else pass('editorial_length');

    // Check for truncated sentences (text ending mid-word before signature)
    const lastSentence = editorialText.trim();
    if (lastSentence.length > 0 && !/[.!?»"')\u2019%]$/.test(lastSentence)) {
      fail('editorial_truncated', `Editorial appears truncated: "...${lastSentence.slice(-60)}"`);
    } else {
      pass('editorial_not_truncated');
    }
  }

  const failed = checks.filter(c => !c.passed);
  if (failed.length > 0) {
    console.error(`\u274c Inline QA failed (${failed.length}/${checks.length} checks):`);
    for (const f of failed) console.error(`  \u2717 ${f.name}: ${f.detail}`);
    return false;
  }
  console.log(`\u2705 Inline QA passed (${checks.length}/${checks.length} checks)`);
  return true;
}

function enforceQaGate() {
  if (process.env.NEWSLETTER_SKIP_QA_GATE === 'true') {
    console.warn('\u26a0\ufe0f  QA gate skipped (NEWSLETTER_SKIP_QA_GATE=true) — inline QA will run before send.');
    return;
  }

  const today = new Date().toISOString().slice(0, 10);
  const reportPath = path.join(QA_DIR, `${today}-report.json`);

  // If a file-based report exists, use it; otherwise fall through to inline QA (runs after email assembly)
  if (fs.existsSync(reportPath)) {
    let report;
    try {
      report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    } catch {
      console.warn('\u26a0\ufe0f  QA report unreadable — inline QA will run before send.');
      return;
    }
    if (!report.passed) {
      console.error('\u274c  QA gate: today\'s report has FAILED checks. Fix issues or set NEWSLETTER_SKIP_QA_GATE=true.');
      process.exit(1);
    }
    const ageHours = ((Date.now() - new Date(report.generatedAt).getTime()) / 3.6e6).toFixed(1);
    console.log(`\u2705 QA file gate passed — report from ${ageHours}h ago (${report.checksPassed}/${report.checksTotal} checks).`);
  } else {
    console.log('\u2139\ufe0f  No QA report for today — inline QA will validate before send.');
  }
}

// ─── Main ───────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--send') ? 'send'
    : args.includes('--dry-run') ? 'dry-run'
    : args.includes('--test') ? 'test'
    : 'preview';
  const noAI = args.includes('--no-ai');
  const digestOnly = args.includes('--digest-only');
  const targetEmail = readArgValue('--target-email');
  const subjectOverride = readArgValue('--subject');
  // --segment=<id> (preview mode only, #4299): synthesize a subscriber whose
  // engagement level / acquisition signals resolve to the requested segment
  // (e.g. hot_jobs, warm_articles, digest, dormant) so QA can inspect real
  // per-segment content assembly without needing a matching Firestore row.
  const segmentOverride = readArgValue('--segment');

  console.log(`\ud83d\udce7 Newsletter v2 | mode: ${mode} | AI: ${!noAI} | digestOnly: ${digestOnly}`);

  const wouldSend = mode === 'send' || mode === 'test';
  if (wouldSend && (EXPERIMENTAL_MODE || !SEND_ENABLED)) {
    console.error('\ud83d\uded1 Invio bloccato: NEWSLETTER_EXPERIMENTAL_MODE o NEWSLETTER_ENABLE_SEND non configurati.');
    process.exit(1);
  }

  if (mode === 'dry-run' && !targetEmail) {
    console.error('❌ --dry-run requires --target-email <email>');
    process.exit(1);
  }

  // QA gate: production send requires a passing QA report from today
  if (mode === 'send') {
    enforceQaGate();
  }

  // Init Firebase (required for test/send/dry-run)
  newsletterMetrics.enter('resume');
  if (mode !== 'preview') {
    await initFirebase();
    try {
      await installFirestoreOpCounterOnAdminSdk(newsletterMetrics);
    } catch (error) {
      console.warn(`⚠️ Firestore op counter unavailable (metrics will lack read/write totals): ${String(error?.message || error).slice(0, 120)}`);
    }
  }
  newsletterMetrics.startMemorySampler();

  // Init AI (unless --no-ai)
  if (!noAI) await initAI();

  // ── Fetch shared content ──
  let exchangeRate = null;
  let exchangeInsight = null;
  if (db) {
    // Same facts, same functions as the workflow's frozen-content probe (lib/newsletter-weekly-facts.mjs).
    const facts = await loadExchangeFacts(db, { log: (line) => console.log(line), warn: console.warn });
    exchangeRate = facts.exchangeRate;
    exchangeInsight = facts.exchangeInsight;
  }
  // Fallback if Firestore unavailable or fetch failed
  if (!exchangeRate) {
    exchangeRate = { rate: 0.9420, previousRate: 0.9385 };
    if (!exchangeInsight) exchangeInsight = { headline: 'CHF/EUR stabile', summary: 'Fallback rate.', bestWeekday: 'N/D', currentMonthAvg: 0.9420, previousMonthAvg: 0.9385 };
  }

  const { jobs } = loadLocalJobsData();
  const jobContextIndex = buildJobContextIndex(jobs);

  // Load job rotation history; subscriber alerts are loaded after the final
  // recipient filters, immediately before Phase 1.
  const recentlyFeaturedJobs = await fetchRecentlyFeaturedJobs();
  if (recentlyFeaturedJobs.length) {
    console.log(`🔄 Job rotation: excluding ${recentlyFeaturedJobs.length} recently featured slugs`);
  }
  const fullNewsletterJobContext = prepareNewsletterJobContext(jobs, recentlyFeaturedJobs);

  // Tool-of-the-week index: shared across all locales so every subscriber sees the
  // same featured tool, but the tool's title/description is rendered in their locale.
  const getFeaturedToolForLocale = (locale) => getFeaturedToolForLocaleAt(locale, Date.now());
  // Campaign ID anchored to the week's Monday (UTC, like the id's own format —
  // see weeklyCampaignId) so multi-day sends share the same ID and the resume
  // below finds what the previous run already delivered.
  const campaignId = mode === 'test' ? `test_${weeklyCampaignId()}` : weeklyCampaignId();
  const resumeState = mode === 'send'
    ? await fetchAlreadySent(campaignId)
    : {
      sent: new Set(),
      ambiguous: new Set(),
      attempted: new Set(),
      chunkSizes: [],
      staleIntentSummary: { count: 0, oldestAgeHours: 0, providers: {} },
    };
  if (mode === 'send' && (!db || !campaignResumeLookupKnown)) {
    throw new Error('Campaign resume and delivery receipts are unavailable; refusing to send without deduplication state.');
  }
  if (mode === 'send' && resumeState.staleIntentSummary.count > 0) {
    const providers = Object.entries(resumeState.staleIntentSummary.providers)
      .map(([provider, count]) => `${provider}:${count}`)
      .join(', ');
    console.warn(
      `⚠️ ${resumeState.staleIntentSummary.count} newsletter delivery intent(s) have been quarantined as unknown for over 1h; no automatic retry. Oldest age: ${resumeState.staleIntentSummary.oldestAgeHours}h${providers ? `; provider counts: ${providers}` : ''}.`,
    );
  }
  const alreadySentForCampaign = resumeState.sent;
  const ambiguousForCampaign = resumeState.ambiguous;
  const attemptedForCampaign = resumeState.attempted;
  const isResume = attemptedForCampaign.size > 0;
  const allowNewDiscoverySelection = mode !== 'send'
    || (campaignResumeLookupKnown && !isResume);
  // Fetch the manifest-pinned public index before freezing a brand-new
  // campaign selection. If the API is already ahead of the site's verified
  // manifest-pinned pull, alignment deliberately selects that local snapshot.
  // An unavailable or unverifiable pair freezes a null slot so the regular
  // digest remains sendable. Resumes keep their immutable Firestore selection
  // and previews continue to use the committed local snapshot.
  const shouldAlignDiscoveryWithSitePull = mode === 'send' && Boolean(db) && allowNewDiscoverySelection;
  const loadedDiscoveryIndex = shouldAlignDiscoveryWithSitePull
    ? await loadOptionalDiscoveryArticleIndexFromHttp()
    : loadDiscoveryArticleIndex();
  const discoveryIndex = shouldAlignDiscoveryWithSitePull
    ? alignDiscoveryIndexWithSitePull(loadedDiscoveryIndex)
    : loadedDiscoveryIndex;
  if (shouldAlignDiscoveryWithSitePull && !discoveryIndex) {
    console.warn(loadedDiscoveryIndex
      ? '[newsletter] discovery index cannot be aligned with a verified localized site pull; freezing an empty optional slot for this campaign.'
      : '[newsletter] discovery index unavailable; freezing an empty optional slot for this campaign.');
  }
  const discoveryByLocale = new Map();
  for (const locale of ['it', 'en', 'de', 'fr']) {
    if (mode === 'send') {
      if (db) {
        // The selection (including an intentional null) is persisted before any
        // recipient is sent. A resumed campaign reuses its existing snapshot;
        // if it predates this feature (or its resume ledger is unreadable), a
        // frozen null prevents the new slot appearing only for the unsent tail.
        const candidate = allowNewDiscoverySelection
          ? chooseDiscoveryArticle(discoveryIndex, campaignId, locale)
          : null;
        let allowLocaleSelection = allowNewDiscoverySelection;
        let candidateWasVerified = false;
        if (candidate) {
          const candidateRoute = await checkDiscoveryArticleRoute(candidate.article, locale);
          candidateWasVerified = candidateRoute.ready;
          if (!candidateRoute.ready) {
            console.warn(`[newsletter] discovery candidate ${candidate.articleId}/${locale} not selected: ${candidateRoute.reason}`);
            allowLocaleSelection = false;
          }
        }
        const frozen = await freezeCampaignDiscoverySelection(db, campaignId, locale, discoveryIndex, {
          allowNewSelection: allowLocaleSelection,
        });
        const frozenMatchesVerifiedCandidate = candidateWasVerified
          && frozen?.articleId === candidate?.articleId
          && frozen.article.title === candidate?.article.title
          && frozen.article.url === candidate?.article.url;
        if (frozen && !frozenMatchesVerifiedCandidate) {
          const frozenRoute = await checkDiscoveryArticleRoute(frozen.article, locale);
          if (!frozenRoute.ready) {
            console.warn(`[newsletter] frozen discovery article ${frozen.articleId}/${locale} suppressed for this run; selection remains unchanged: ${frozenRoute.reason}`);
            discoveryByLocale.set(locale, null);
            continue;
          }
        }
        discoveryByLocale.set(
          locale,
          frozen,
        );
      } else {
        discoveryByLocale.set(locale, null);
      }
    } else {
      discoveryByLocale.set(
        locale,
        nonPersistedDiscoverySelection(discoveryIndex, campaignId, locale),
      );
    }
  }
  const discoveryLocales = [...discoveryByLocale.values()].filter(Boolean).length;
  if (mode === 'send' && !db) {
    console.warn('⚠️ Firestore unavailable; discovery newsletter slot is disabled for this run.');
  } else {
    console.log(`📰 Discovery newsletter slot: ${discoveryLocales}/4 locales frozen`);
  }
  const featuredArticle = await pickFeaturedArticle();
  const issueNumber = isResume ? null : await getNextIssueNumber({ persist: mode === 'send' });
  if (issueNumber) console.log(`📰 Issue #${issueNumber}`);
  if (isResume) {
    console.log(`🔄 Resuming campaign ${campaignId} (${alreadySentForCampaign.size} confirmed, ${ambiguousForCampaign.size} quarantined as unknown)`);
  }

  // ── Preview mode ──
  if (mode === 'preview') {
    // --locale <it|en|de|fr> lets segment/content previews be inspected in any
    // supported locale (same idiom as newsletter-winback-campaign.mjs --preview
    // --locale); unknown values normalize to 'it' via nlNormLocale.
    const locale = nlNormLocale(readArgValue('--locale') || 'it');
    const previewFeaturedTool = getFeaturedToolForLocale(locale);
    const previewJobs = validateJobUrls(
      matchJobsForSubscriber({ locationInterest: null, sectorInterest: null }, fullNewsletterJobContext, 4),
      fullNewsletterJobContext,
    );
    let briefing = noAI
      ? getFallbackBriefing(locale, exchangeRate)
      : (await generateLocaleBriefing({
          locale, exchangeRate, exchangeInsight, weeklyFact: getWeeklyFact(locale), featuredTool: previewFeaturedTool,
        }, { deadlineMs: Date.now() + AI_PHASE_BUDGET_MS })) || getFallbackBriefing(locale, exchangeRate);
    // Always inject job links — applies to both AI and fallback briefings
    briefing = injectJobAndCompanyLinks(briefing, previewJobs, locale);
    briefing = injectToolLinks(briefing, locale);

    const previewSubscriber = segmentOverride
      ? synthesizeSubscriberForSegment(segmentOverride)
      : { engagementLevel: 'hot' }; // legacy default profile when --segment is omitted
    const articleContent = resolveNewsletterArticle({
      subscriber: previewSubscriber,
      locale,
      campaignId,
      featuredArticleFn: featuredArticle,
    });
    const discoverySelection = omitDuplicateDiscoveryArticle(
      discoveryByLocale.get(locale) || null,
      articleContent.article,
    );
    articleContent.discoveryArticle = discoverySelection?.article || null;
    if (segmentOverride) console.error(`🎯 Preview segment: ${articleContent.segment}`);

    const html = buildNewsletter({
      aiBriefing: briefing,
      exchangeRate,
      matchedJobs: previewJobs,
      totalJobs: jobs.length,
      article: articleContent.article,
      discoveryArticle: articleContent.discoveryArticle,
      featuredTool: previewFeaturedTool,
      weeklyFact: getWeeklyFact(locale),
      metrics: loadDashboardMetrics(),
      locale,
      issueNumber,
      interest: inferInterest(previewSubscriber),
      recommendationCampaign: campaignId,
      unsubscribeUrl: `${BASE_URL}/?action=unsubscribe&email=preview@example.com`,
      resubscribeUrl: `${BASE_URL}/?action=resubscribe&email=preview@example.com`,
    });
    process.stdout.write(html);
    if (flushScores) await flushScores();
    return;
  }

  // ── Fetch subscribers ──
  newsletterMetrics.enter('audience');
  let subscribers;
  // Per-user send-time (#3798): site-wide fallback hour, populated below only
  // for a real 'send' run (test/dry-run recipients are single-target and
  // don't need — nor compute — the site-wide aggregate).
  let globalPreferredHour = { hourUtc: null, sampleUsers: 0 };
  // Unsent audience of this campaign before the daily cap trims it (send mode
  // only); null elsewhere, where every built email is the whole audience.
  let unsentBeforeDailyCap = null;
  let allJobAlerts = new Map();
  if (mode === 'test') {
    const target = targetEmail
      ? await fetchTargetSubscriber(targetEmail)
      : { subscriber: null, refusal: null };
    // A refusal is a REFUSAL here too, not a cue to invent a profile: the
    // synthetic fallback exists for an address with NO document (the owner's
    // own mailbox, a seed address), and letting it stand in for a document
    // that failed a suppression check would reopen an explicit stop through
    // --test.
    if (target.refusal) {
      console.error(`❌ Test target not eligible: ${maskAddress(targetEmail)} — ${target.refusal}. Use --preview for the HTML.`);
      process.exit(1);
    }
    subscribers = target.subscriber ? [target.subscriber] : [{
      email: targetEmail || ADMIN_EMAIL,
      locale: 'it',
      sourceChannel: 'newsletter_page',
      locationInterest: null,
      sectorInterest: null,
      preferences: { jobs: true, taxUpdates: true },
    }];
    console.log(`\ud83d\udce8 Test mode: ${maskAddress(subscribers[0].email)}${target.subscriber ? ' (Firestore profile)' : ' (fallback profile)'}`);
  } else if (mode === 'dry-run') {
    const { subscriber, refusal } = await fetchTargetSubscriber(targetEmail);
    if (!subscriber) {
      console.error(`❌ Dry-run target not found or not eligible: ${maskAddress(targetEmail)}${refusal ? ` — ${refusal}` : ''}`);
      process.exit(1);
    }
    subscribers = [subscriber];
    console.log(`🧪 Dry-run target: ${maskAddress(subscriber.email)}`);
  } else {
    // Audience: the full scan, or (resumes, NEWSLETTER_AUDIENCE_SCAN_MODE) the frozen
    // audience of the campaign plus its delta. Everyone still passes the consent and
    // suppression predicate on every run, before the claim.
    subscribers = await resolveSendAudience(campaignId, attemptedForCampaign);
    console.log(`\ud83d\udce8 Send mode: ${subscribers.length} active subscribers`);

    // Per-user send-time (#3798): fetchSubscribers() (only reached in the real
    // 'send' branch) attached the site-wide preferred-hour aggregate computed
    // from every subscriber's raw preferred_send_hour_utc. Persist it on
    // newsletter_subscribers/_meta_ so send-job-alerts.mjs can read the same
    // global fallback for its own recipients -- real sends only, guarded
    // explicitly even though this branch is currently the only caller.
    globalPreferredHour = subscribers.globalPreferredHour || { hourUtc: null, sampleUsers: 0 };
    // The frozen audience carries the hour its first scan computed from every row: a
    // resume has not read the rest of the collection, so it neither recomputes nor rewrites it.
    if (mode === 'send' && db && subscribers.audienceSource !== 'frozen') {
      try {
        // Written only when it changes (perf-plan email senders, C5): every write to
        // newsletter_subscribers/_meta_ fires three Cloud Functions, and the hour is
        // the same on almost every resume day.
        const metaNow = await readMetaDoc();
        if (shouldPersistGlobalPreferredHour(metaNow, globalPreferredHour, Date.now())) {
          await writeMetaDoc({
            global_preferred_send_hour_utc: globalPreferredHour.hourUtc,
            global_preferred_send_sample_users: globalPreferredHour.sampleUsers,
            global_preferred_send_updated_at: new Date(),
          });
          newsletterMetrics.count('metaWrites');
          console.log(`\ud83d\udd50 Global preferred send hour: ${globalPreferredHour.hourUtc ?? 'n/a'} UTC (${globalPreferredHour.sampleUsers} qualified users)`);
        } else {
          newsletterMetrics.count('metaWritesSkipped');
          console.log(`\ud83d\udd50 Global preferred send hour unchanged: ${globalPreferredHour.hourUtc ?? 'n/a'} UTC`);
        }
      } catch (e) {
        console.warn('\u26a0\ufe0f  Global preferred send hour persist failed:', e?.message);
      }
    }

    // ── Job-alert cooldown (symmetric to the 36h newsletter cooldown in
    // send-job-alerts.mjs:NEWSLETTER_COOLDOWN_MS): skip subscribers who
    // received a job alert in the last 36h, so nobody gets two automated
    // emails within the same ~1.5-day window. Reads job_alert_subscribers/
    // {email}.last_sent_at, written by send-job-alerts.mjs after each send.
    // SKIP_JOB_ALERT_COOLDOWN=1 bypasses this (manual/test sends).
    // Bounded deferral: after the first days of the campaign week the cooldown
    // is lifted, or daily job-alert recipients would never get the issue
    // (scripts/lib/newsletterJobAlertCooldown.mjs).
    const cooldownApplies = jobAlertCooldownApplies({ campaignId, nowMs: Date.now() });
    if (!cooldownApplies) {
      console.log(`\ud83d\udce8 Job-alert cooldown lifted: ${campaignId} is past its ${JOB_ALERT_COOLDOWN_MAX_DEFER_DAYS}-day deferral window`);
    }
    const JOB_ALERT_COOLDOWN_MS = process.env.SKIP_JOB_ALERT_COOLDOWN === '1' || !cooldownApplies ? 0 : JOB_ALERT_COOLDOWN_DEFAULT_MS;
    if (JOB_ALERT_COOLDOWN_MS > 0 && db) {
      const nowMs = Date.now();
      let cooldownSet = new Set();
      try {
        cooldownSet = await loadRecentJobAlertCooldownEmails(db, nowMs - JOB_ALERT_COOLDOWN_MS);
      } catch (e) {
        // The previous per-recipient reads failed open for the affected chunk;
        // keep the same outcome if a window query cannot be served.
        console.warn(`\u26a0\ufe0f  Job-alert cooldown lookup failed: ${e?.message || e}`);
      }
      if (cooldownSet.size > 0) {
        const before = subscribers.length;
        subscribers = subscribers.filter((s) => !cooldownSet.has(normalizeEmail(s.email)));
        console.log(`\ud83d\udce8 Job-alert cooldown (36h): ${before - subscribers.length} subscriber(s) deferred (job alert sent recently)`);
      }
    }
    // ── Digest targeting ──
    // Design decision: By default, ALL subscribers receive the weekly Monday digest.
    // The subscriber `type` field (e.g., 'weekly_digest', 'general') is informational
    // and preserved for analytics/segmentation, but does NOT gate delivery.
    //
    // When --digest-only is passed, only subscribers with type='weekly_digest' receive
    // the email. This is intended for future use if we add separate campaign types
    // (e.g., breaking news, tax alerts) where only digest subscribers should get
    // the Monday automated email while other subscribers get targeted campaigns.
    //
    // Current behavior: all subscribers get the Monday digest (safest default).
    if (digestOnly) {
      const beforeCount = subscribers.length;
      subscribers = subscribers.filter(s => s.type === 'weekly_digest');
      console.log(`\ud83c\udfaf Digest-only filter: ${beforeCount} -> ${subscribers.length} subscribers (type='weekly_digest' only)`);
    }

    if (subscribers.length === 0) {
      console.warn('\u26a0\ufe0f No subscribers found. Aborting.');
      return;
    }

    // Resume as early as possible. This must happen after the cooldown and
    // digest filters (which define this run's eligible audience), but before
    // enrich/matching/cohort/AI work below.
    if (attemptedForCampaign.size > 0) {
      const before = subscribers.length;
      subscribers = filterUnsentSubscribers(subscribers, attemptedForCampaign);
      console.log(`📋 Campaign resume pre-filter: ${before} eligible → ${subscribers.length} unattempted (skipped ${before - subscribers.length})`);
    }

    if (subscribers.length === 0) {
      console.log('✅ All eligible subscribers already received this campaign. Nothing to prepare or send.');
      return;
    }

    // Daily cap BEFORE Phase 1-5: build (and pay AI for) only the emails this
    // run can actually send. See capSubscribersToDailyLimit.
    unsentBeforeDailyCap = subscribers.length;
    const capped = capSubscribersToDailyLimit(subscribers, DAILY_SEND_LIMIT);
    if (capped.deferred > 0) {
      subscribers = capped.kept;
      console.log(`⏱️  Daily cap (pre-build): preparing ${subscribers.length}/${unsentBeforeDailyCap} (limit: ${DAILY_SEND_LIMIT}/day); ${capped.deferred} deferred to the next run, no AI briefing built for them.`);
    }
  }

  newsletterMetrics.enter('alerts');
  newsletterMetrics.set('audienceSize', subscribers.length);
  const alertLoad = await loadJobAlertsForSubscribers(
    db,
    subscribers.map((subscriber) => subscriber.email),
  );
  allJobAlerts = alertLoad.alertsByEmail;
  if (mode === 'send') {
    const personalization = await attachApplicationIntentPersonalization(db, subscribers);
    subscribers = personalization.subscribers;
  }

  subscribers = subscribers.map((subscriber) => enrichSubscriberJobContext(subscriber, jobContextIndex));

  // ── Build personalized emails (optimized pipeline) ──
  // Build valid slug index for URL validation in final HTML
  const validJobSlugs = fullNewsletterJobContext.validSlugs;

  // ── Phase 1: Match jobs for all subscribers & build cohorts ──
  console.log('\n📋 Phase 1: Job matching & cohort grouping...');
  // Canary gate: broadcast-restricted ads never enter a non-owner's candidate
  // pool, so a test listing can't surface in real subscribers' newsletters (nor
  // displace a real job from the top-4). The owner still sees them.
  const jobsNoCanary = jobs.filter((j) => !isCanaryJob(j));
  const publicNewsletterJobContext = prepareNewsletterJobContext(jobsNoCanary, recentlyFeaturedJobs);
  // Affinity profiles are needed only by the affinity treatment. The newness
  // treatment is independent of personal profiles, so its run does not pay
  // those Firestore reads. Without Firestore (preview) or on a failed read
  // everybody gets the standard order — never a blocked send.
  const affinityNow = new Date();
  const needsAffinityProfiles = rankingNeedsAffinityProfile({ config: JOB_EMAIL_RANKING_CONFIG });
  const { profiles: affinityProfiles, stats: affinityLoadStats } = needsAffinityProfiles
    ? await loadJobEmailAffinityProfiles(
      db,
      subscribers.map((subscriber) => ({
        email: normalizeEmail(subscriber.email),
        optOut: subscriber.rankingPersonalizationOptOut === true,
      })),
    )
    : {
      profiles: new Map(),
      stats: { recipients: 0, opted_out: 0, read: 0, found: 0, failed: 0, skipped_reason: 'not_required' },
    };
  newsletterMetrics.enter('matching');
  const subscriberData = subscribers.map((subscriber) => {
    const locale = nlNormLocale(subscriber.locale);
    const subscriberAlerts = allJobAlerts.get((subscriber.email || '').toLowerCase()) || [];
    const eligibleJobContext = isOwnerEmail(subscriber.email)
      ? fullNewsletterJobContext
      : publicNewsletterJobContext;
    const rankingVariant = assignJobRankingVariant({
      subjectId: subscriber.email,
      config: JOB_EMAIL_RANKING_CONFIG,
    });
    const { affinityProfile, affinityScorer } = affinityRankingContext(
      affinityProfiles.get(normalizeEmail(subscriber.email)) ?? null,
      affinityNow,
    );
    // An active ranking treatment chooses among a wider relevant pool (the
    // same twelve the retired CTR treatment had); control keeps the historical
    // top four.
    const candidateLimit = getNewsletterCandidateLimit(rankingVariant, {
      affinityScorer,
      config: JOB_EMAIL_RANKING_CONFIG,
    });
    const rawMatched = matchJobsForSubscriber(subscriber, eligibleJobContext, candidateLimit, locale);
    const validatedJobs = validateJobUrls(rawMatched, fullNewsletterJobContext).map((job) => ({
      ...job,
      alertMatch: jobMatchesAlerts(job, subscriberAlerts),
    }));
    const matchedJobs = rankNewsletterJobs(validatedJobs, {
      variant: rankingVariant,
      affinityScorer,
      config: JOB_EMAIL_RANKING_CONFIG,
    });
    const cohortKey = `${locale}:${jobSetHash(matchedJobs)}`;
    return { subscriber, locale, matchedJobs, cohortKey, rankingVariant, rankingAffinityProfile: affinityProfile };
  });
  {
    const variantCounts = {};
    let withProfile = 0;
    for (const entry of subscriberData) {
      variantCounts[entry.rankingVariant] = (variantCounts[entry.rankingVariant] || 0) + 1;
      if (entry.rankingAffinityProfile) withProfile++;
    }
    console.log(`  🎯 Job-email ranking: ${JSON.stringify(variantCounts)} subscribers; ${withProfile} with a valid affinity profile (profiles ${JSON.stringify(affinityLoadStats)})`);
  }

  // Group by cohort (same locale + same job set = same AI briefing)
  const cohorts = new Map();
  for (const entry of subscriberData) {
    if (!cohorts.has(entry.cohortKey)) {
      cohorts.set(entry.cohortKey, {
        locale: entry.locale,
        matchedJobs: entry.matchedJobs,
        subscriber: entry.subscriber, // representative subscriber for AI prompt
        members: [],
      });
    }
    cohorts.get(entry.cohortKey).members.push(entry);
  }
  console.log(`  ${subscribers.length} subscribers → ${cohorts.size} cohorts`);
  newsletterMetrics.set('cohorts', cohorts.size);

  // ── Phase 2: ONE combined AI content response per locale ──
  // The model writes the shared editorial briefing and all A/B subject
  // templates together. injectJobAndCompanyLinks then prepends each cohort's
  // own jobs, and Phase 5 fills the subject templates from those exact jobs.
  // This keeps the locale-level call budget even though job sets are
  // personalised (255 → 217, 109 → 96), instead of returning to the old
  // per-cohort AI calls that took 73 calls / 2h21 for 255 recipients and ~700
  // calls for a 2119-cohort Monday campaign.
  const locales = [...new Set([...cohorts.values()].map((c) => c.locale))];

  newsletterMetrics.enter('ai');
  const variantIds = listVariantIds();
  const subjectKey = newsletterSubjectKey;
  console.log(`🧠 Phase 2: combined AI content (1 call per locale: ${locales.join(', ')}; ${variantIds.length} subject templates/locale)...`);
  const briefingDeadlineMs = Date.now() + AI_PHASE_BUDGET_MS;
  const localeContentCalls = new Map();
  // Campaign content freeze (perf-plan email senders, C4): the combined content of
  // a (campaign, locale) is generated once and reused by the resume runs while no
  // fact in the text has gone false (scripts/lib/newsletter-campaign-content.mjs).
  // Read in `send` and `dry-run`; written only in `send`. RC kill switch:
  // NEWSLETTER_CAMPAIGN_CONTENT_FREEZE=off regenerates every run, as before.
  const freezeMode = resolveFreezeMode(process.env.NEWSLETTER_CAMPAIGN_CONTENT_FREEZE);
  const freezeScope = (mode === 'send' || mode === 'dry-run') && Boolean(db);
  const campaignContentFor = createCampaignContentProvider({
    db,
    mode: freezeScope ? freezeMode : 'off',
    persist: mode === 'send',
    campaignId,
    variants: variantIds,
    campaignLocales: locales,
    thresholdPct: resolveRateThresholdPct(process.env.NEWSLETTER_CONTENT_FREEZE_RATE_THRESHOLD_PCT),
    metrics: newsletterMetrics,
    generate: (ctx) => generateLocaleNewsletterContent(ctx, { deadlineMs: briefingDeadlineMs, variants: variantIds }),
    // A frozen document is re-run through today's acceptance functions: a stricter
    // sanitizer or subject gate must also apply to content written yesterday.
    revalidate: (content) => {
      const briefing = sanitizeAIBriefingHtml(content.briefing);
      if (!briefing) return null;
      return {
        briefing,
        subjects: Object.fromEntries(variantIds.map((variant) => [variant, acceptAISubjectTemplate(content.subjects?.[variant])])),
      };
    },
  });
  const contentFor = noAI ? null : (loc) => {
    if (!localeContentCalls.has(loc)) {
      localeContentCalls.set(loc, campaignContentFor({
        locale: loc,
        exchangeRate, exchangeInsight,
        weeklyFact: getWeeklyFact(loc),
        featuredTool: getFeaturedToolForLocale(loc),
      }));
    }
    return localeContentCalls.get(loc);
  };
  const { briefingMap, localeBriefings, localeContents, aiCohorts, fallbackCohorts } = await composeCohortBriefings(cohorts, {
    locales,
    exchangeRate,
    generate: contentFor,
  });
  const subjectMap = new Map();
  for (const loc of locales) {
    for (const variant of variantIds) {
      const template = localeContents.get(loc)?.subjects?.[variant];
      subjectMap.set(subjectKey(loc, variant), template || getVariantFallback(variant, loc));
    }
  }
  if (subjectOverride) {
    for (const loc of locales) for (const variant of variantIds) subjectMap.set(subjectKey(loc, variant), subjectOverride);
  }
  newsletterMetrics.set('aiLocales', locales.length);
  newsletterMetrics.set('aiBriefings', localeBriefings.size);
  newsletterMetrics.enter('assemble');
  console.log(`  ✓ ${localeBriefings.size}/${locales.length} locale AI briefings (${aiCohorts} cohorts on AI, ${fallbackCohorts} on the fallback template)`);
  console.log(`  ✓ ${subjectMap.size} subject templates: ${[...subjectMap.entries()].map(([k, s]) => `${k}="${s}"`).join(', ')}`);

  // ── Phase 4: Generate autologin codes (deterministic HMAC, no async needed) ──
  console.log('🔑 Phase 4: Autologin codes (HMAC)...');
  const codeMap = new Map();
  let optedOutCount = 0;
  for (const subscriber of subscribers) {
    if (subscriber.autologinEnabled === false) {
      codeMap.set(subscriber.email, null);
      optedOutCount++;
    } else {
      codeMap.set(subscriber.email, generateAutologinCode(subscriber.email));
    }
  }
  console.log(`  ✓ ${codeMap.size} autologin codes processed (${optedOutCount} opted out)`);

  // ── Phase 5: Assemble emails (CPU-only, no async) ──
  console.log('📦 Phase 5: Assembling emails...');
  const metrics = loadDashboardMetrics();
  const emails = [];

  // Auto-promotion: bias the variant split toward the recent winner (on by
  // default; null/empty = even split until a significant winner exists). The
  // global winner is the assembly-time default; the per-provider winner is
  // applied at send time once the provider is known (finalizeForProvider below).
  const winners = await resolveWinnersForCampaign(db, campaignId, { persist: mode === 'send' });
  const promotedVariant = winners.global;

  // Per-user send-time (#3798): tally so the dry-run/preview table + the
  // post-send log can report immediate vs scheduled, broken down by source.
  const scheduleTally = { immediate: 0, personal: 0, global: 0 };
  // Provider-level winner promotion happens after assembly. Keep the already
  // rendered subject variants by recipient so a promoted variant still uses
  // that recipient's own jobs, without putting internal data on provider
  // payloads.
  const subjectVariantsByEmail = new Map();

  for (const { subscriber, locale, matchedJobs, cohortKey, rankingVariant, rankingAffinityProfile } of subscriberData) {
    const briefing = briefingMap.get(cohortKey);
    // A/B test: deterministic per-subscriber variant (stable for this campaign),
    // epsilon-greedy when a winner is promoted. Fall back to the first variant's
    // subject, then the variant fallback, so a missing (locale,variant) entry
    // can never leave subject undefined.
    const variant = assignSubjectVariant(subscriber.email, campaignId, { promotedVariant, epsilon: DEFAULT_EPSILON });
    const renderedSubjects = Object.fromEntries(variantIds.map((subjectVariant) => [
      subjectVariant,
      renderNewsletterSubject(subjectMap.get(subjectKey(locale, subjectVariant)), {
        matchedJobs,
        locale,
        variant: subjectVariant,
      }),
    ]));
    subjectVariantsByEmail.set(normalizeEmail(subscriber.email), renderedSubjects);
    const subject = renderedSubjects[variant]
      || renderedSubjects[variantIds[0]]
      || getVariantFallback(variant, locale);

    // Segment content assembly (#4299): engagement level x inferred interest
    // picks a campaign-rotated article from real article-performance winners —
    // cluster-preferred for hot/warm, flat-ranked for cool/cold/dormant —
    // falling back to the globally-rotated featuredArticle when nothing
    // localizes.
    const articleContent = resolveNewsletterArticle({
      subscriber,
      locale,
      campaignId,
      featuredArticleFn: featuredArticle,
    });
    const discoverySelection = omitDuplicateDiscoveryArticle(
      discoveryByLocale.get(locale) || null,
      articleContent.article,
    );
    articleContent.discoveryArticle = discoverySelection?.article || null;
    const rankingDeliveryId = buildJobEmailDeliveryId({
      surface: 'newsletter',
      surfaceId: 'newsletter_weekly',
      recipientId: subscriber.email,
      campaignId,
      runId: JOB_EMAIL_RANKING_RUN_ID,
    });

    const html = buildNewsletter({
      aiBriefing: briefing,
      exchangeRate,
      matchedJobs,
      totalJobs: jobs.length,
      article: articleContent.article,
      discoveryArticle: articleContent.discoveryArticle,
      featuredTool: getFeaturedToolForLocale(locale),
      weeklyFact: getWeeklyFact(locale),
      metrics,
      locale,
      // High-confidence first name resolved in subscriberFromFirestoreRow
      // (stored firstName/name → harvested display name → dataset email guess),
      // or null → generic greeting. personalizeGreeting title-cases it.
      recipientName: subscriber.firstName,
      issueNumber,
      // Recommended (revenue) block (#4450): segment relevance + acquisition
      // tracking so the affiliate/sponsor link is attributed to the email
      // channel and the originating signup surface.
      interest: inferInterest(subscriber),
      acquisitionSource: subscriber.source || subscriber.sourceComponent || subscriber.sourceChannel || null,
      recommendationCampaign: campaignId,
      rankingSurfaceId: 'newsletter_weekly',
      rankingVariant: rankingVariant || 'control',
      newsletterId: campaignId,
      rankingDeliveryId,
      // Il template non puo' importare crypto (finisce nel bundle del browser):
      // l'hash del fallback per i job senza id lo forniamo noi, che giriamo in Node.
      rankingStableJobId: stableJobId,
      // makeUnsubscribeUrl points at the site root and is handled by the SPA,
      // which REJECTS it with "Link non valido" unless the URL carries the `ac`
      // autologin code. That code is normally injected a few lines below by
      // personalizeHtmlWithToken — but `codeMap` holds NULL for any subscriber
      // with autologinEnabled === false, and makeAuthenticatedUrl with a null
      // code adds no `ne` and no `ac`. Those recipients were getting a
      // footer unsubscribe link that cannot work: the exact #5672 shape, on the
      // exact link the LPD art. 25/32 complaint was about. For them use the
      // one-click endpoint instead — it goes straight to the Cloud Function and
      // needs no autologin at all (functions/src/lib/newsletterUrls.js).
      // Reported by the post-send audit as `spa_action_without_ac` (#5682).
      unsubscribeUrl: codeMap.get(subscriber.email)
        ? makeUnsubscribeUrl(subscriber.email)
        : makeOneClickUnsubscribeUrl(subscriber.email),
      resubscribeUrl: makeResubscribeUrl(subscriber.email),
      // fallbackUnsigned: true reproduces this script's pre-consolidation
      // behavior (an unsigned link instead of a dropped one when
      // NEWSLETTER_SECRET is unset) — see functions/src/lib/newsletterUrls.js.
      // email.toLowerCase() reproduces the old local implementation's exact
      // query-param + token casing (subscriber.email is already lowercased
      // by subscriberFromFirestoreRow.mjs, so this is a no-op today, kept
      // explicit so behavior doesn't depend on that upstream invariant).
      preferencesUrl: makePreferencesUrl(subscriber.email.toLowerCase(), locale, { fallbackUnsigned: true }),
    });

    // Personalize links with pre-generated HMAC autologin code (never expires)
    const autologinCode = codeMap.get(subscriber.email);
    const personalizedHtml = personalizeHtmlWithToken(subscriber.email, html, autologinCode, {
      jobs: matchedJobs,
      surfaceId: 'newsletter_weekly',
      deliveryId: rankingDeliveryId,
      variant: rankingVariant || 'control',
      newsletterId: campaignId,
    });
    const sanitizedHtml = sanitizeJobUrls(personalizedHtml, validJobSlugs);

    // Per-user send-time (#3798): resolve this subscriber's effective
    // preferred hour (personal → global → none) and turn it into a concrete
    // UTC instant for the cascade's `scheduledAt`. The cascade itself decides
    // whether the chosen provider actually supports scheduling and returns
    // the authoritative `scheduledFor` on the send result (see persistSent).
    let scheduledAt = null;
    let sendTimeSource = null;
    // --test (mode==='test') is an operator verification send to a single
    // --target-email — it must land immediately so the operator can confirm
    // it works, not get deferred to some subscriber's preferred hour. Only
    // 'send' resolves scheduling for the real cascade; 'dry-run' also runs
    // this block (never sent) purely so its report can print the distribution
    // that a real 'send' run would produce — see logScheduleDistribution below.
    if ((mode === 'send' || mode === 'dry-run') && perUserSendTimeEnabled()) {
      const resolved = resolveEffectivePreferredHour({
        subscriberDoc: subscriber,
        globalHour: globalPreferredHour.hourUtc,
      });
      if (resolved.hourUtc !== null) {
        scheduledAt = computeScheduledSendAt({ preferredHourUtc: resolved.hourUtc, email: subscriber.email });
        sendTimeSource = resolved.source;
      }
    }
    scheduleTally[sendTimeSource || 'immediate'] += 1;

    emails.push({
      recipient: subscriber,
      // is_operator_verification (#3798 report accuracy): mode==='test' sends go to a
      // single --target-email for manual QA, not real subscriber traffic — flagged so
      // report-send-hour-impact.mjs can exclude them instead of miscounting them as
      // "immediate/pre-feature" sends.
      meta: {
        campaignId,
        subject,
        variant,
        sendTimeSource,
        segment: articleContent.segment,
        discoveryArticleId: discoverySelection?.articleId || null,
        discoveryProvider: discoverySelection?.provider || null,
        discoveryCommit: discoverySelection?.sourceCommit || null,
        isOperatorVerification: mode === 'test',
        rankingDeliveryId,
        rankingVariant: rankingVariant || 'control',
        rankingAffinityProfile: rankingAffinityProfile === true,
        rankingJobs: matchedJobs,
      },
      payload: {
        from: FROM_EMAIL,
        to: [subscriber.email],
        subject,
        html: sanitizedHtml,
        text: htmlToText(sanitizedHtml),
        headers: buildEmailHeaders(subscriber.email, campaignId),
        ...(scheduledAt ? { scheduledAt } : {}),
        tags: [
          { name: 'campaign_id', value: campaignId },
          { name: 'subscriber_locale', value: locale },
          { name: 'source_channel', value: subscriber.sourceChannel || 'newsletter_page' },
          { name: 'version', value: 'v2-ai-cohort' },
          // A/B subject variant — read by the Resend webhook (tags.variant) and
          // recomputed deterministically by scripts/newsletter-ab-report.mjs.
          { name: 'variant', value: variant },
          { name: 'ranking_delivery_id', value: rankingDeliveryId },
          { name: 'ranking_variant', value: rankingVariant || 'control' },
        ],
      },
    });
  }

  console.log(`📅 Per-user send-time: ${scheduleTally.personal + scheduleTally.global} scheduled (personal=${scheduleTally.personal}, global=${scheduleTally.global}), ${scheduleTally.immediate} immediate`);

  console.log(`\n🧠 AI stats: ${localeBriefings.size}/${locales.length} combined locale responses for ${cohorts.size} cohorts (${fallbackCohorts} on the fallback template), ${subjectMap.size} subject templates`);

  // ── Inline QA check on first email ──
  if (emails.length > 0) {
    const samplePayload = emails[0].payload;
    const qaOk = inlineQaCheck(samplePayload.html, samplePayload.subject);
    if (!qaOk) {
      console.error('\u274c Inline QA failed — aborting send. Fix the issues and retry.');
      process.exit(1);
    }
  }

  // ── Resume tracking: skip already-sent subscribers ──
  // alreadySentForCampaign was fetched earlier (before issue number logic)
  const alreadySent = alreadySentForCampaign;
  let pendingEmails = emails;
  if (attemptedForCampaign.size > 0) {
    pendingEmails = emails.filter(e => !attemptedForCampaign.has(normalizeEmail(e.recipient.email)));
    console.log(`📋 Resume: ${alreadySent.size} confirmed + ${ambiguousForCampaign.size} quarantined, ${pendingEmails.length} remaining`);
  }

  // ── Daily cap: limit to DAILY_SEND_LIMIT for production sends ──
  // Normally a no-op: send mode already trimmed `subscribers` to the same
  // prefix before Phase 1 (capSubscribersToDailyLimit). Kept as the last
  // guard in front of the cascade.
  let cappedEmails = pendingEmails;
  if (mode === 'send' && pendingEmails.length > DAILY_SEND_LIMIT) {
    cappedEmails = pendingEmails.slice(0, DAILY_SEND_LIMIT);
    console.log(`⏱️  Daily cap: sending ${cappedEmails.length}/${pendingEmails.length} (limit: ${DAILY_SEND_LIMIT}/day). Run again tomorrow for the rest.`);
  }

  if (cappedEmails.length === 0) {
    console.log('\u2705 All subscribers already received this campaign. Nothing to send.');
    if (flushScores) await flushScores();
    return;
  }

  if (mode === 'dry-run') {
    const first = cappedEmails[0];
    console.log('🧪 Dry-run complete: no email provider called, no campaign send persisted.');
    console.log(`  recipients: ${cappedEmails.length}`);
    console.log(`  to: ${first?.payload?.to?.join(', ') || 'n/a'}`);
    console.log(`  subject: ${first?.payload?.subject || 'n/a'}`);
    console.log(`  matched jobs: ${subscriberData[0]?.matchedJobs?.map((job) => job.slug || job.title).join(', ') || 'none'}`);
    logScheduleDistribution(cappedEmails, {
      getScheduledAt: (item) => item.payload?.scheduledAt,
      getSource: (item) => item.meta?.sendTimeSource,
    });
    if (flushScores) await flushScores();
    return;
  }

  // ── Send ──
  newsletterMetrics.enter('send');
  newsletterMetrics.set('emailsBuilt', emails.length);
  const apiKey = process.env.RESEND_API_KEY;
  if (EMAIL_PROVIDER === 'resend' && !apiKey) {
    console.error('\u274c RESEND_API_KEY required');
    process.exit(1);
  }

  // Per-provider auto-promotion: once the cascade picks the provider, swap the
  // subject to that provider's winning variant (epsilon-greedy). The body HTML is
  // variant-independent, so only the subject + the `variant` tag change. Reads
  // everything from the self-describing payload so it can run inside the generic
  // cascade. Never throws → on any issue the assembly-time (global) variant stays.
  const finalizeForProvider = (payload, provider) => {
    try {
      const email = payload?.to?.[0];
      if (!email) return;
      const promoted = winners.byProvider[provider] ?? winners.global;
      if (!promoted) return; // nothing significant for this provider → keep default
      const loc = payload.tags?.find((t) => t.name === 'subscriber_locale')?.value || 'it';
      const variant = assignSubjectVariant(email, campaignId, { promotedVariant: promoted, epsilon: DEFAULT_EPSILON });
      const renderedSubjects = subjectVariantsByEmail.get(normalizeEmail(email));
      const fallbackTemplateSubject = renderNewsletterSubject(subjectMap.get(subjectKey(loc, variant)), {
        locale: loc,
        variant,
        matchedJobs: [],
      });
      payload.subject = renderedSubjects?.[variant]
        || renderedSubjects?.[variantIds[0]]
        || fallbackTemplateSubject
        || getVariantFallback(variant, loc);
      const vtag = payload.tags?.find((t) => t.name === 'variant');
      if (vtag) vtag.value = variant;
      else payload.tags?.push({ name: 'variant', value: variant });
    } catch { /* leave payload unchanged */ }
  };

  // ── Track provider-accepted emails for resume ──
  // `db` is optional in this script (fixture runs have none) — without it there
  // is nothing to resume from and nothing to record.
  const deliveryAttemptId = randomUUID();
  const resume = mode === 'send' && db
    ? createResumeWriter(db, resumeLogOpts(campaignId), resumeChunkState(resumeState.chunkSizes || []))
    : null;
  // Batch bookkeeping (perf-plan email senders, point 3). `NEWSLETTER_BATCH_BOOKKEEPING`
  // = `on` (default) | `off`: `off` is the kill switch back to the per-email
  // transactions. A failed batch always falls back to them, never to a send without intent.
  const bookkeepingMode = resolveBatchBookkeepingMode(process.env.NEWSLETTER_BATCH_BOOKKEEPING);
  activeBookkeeper = mode === 'send' && db && bookkeepingMode === 'on' ? buildNewsletterBookkeeper() : null;
  newsletterMetrics.set('bookkeepingMode', activeBookkeeper ? 'batch' : 'transactions');
  let sendResult;
  try {
    sendResult = await sendEmailBatch(
      cappedEmails,
      finalizeForProvider,
      resume ? (email) => resume.record(email) : null,
      resume ? async (email, item, error) => {
        // The per-recipient receipt is the dedupe authority. Write its frozen
        // article attribution before the aggregate resume marker.
        await persistAmbiguousDelivery(item.recipient, item.meta, error.provider, deliveryAttemptId);
        await resume.recordAmbiguous(email);
      } : null,
      mode === 'send' && db
        ? (item, provider) => (activeBookkeeper
          ? activeBookkeeper.requestIntent(item, provider, deliveryAttemptId)
          : claimNewsletterDeliveryIntent(item, provider, deliveryAttemptId))
        : null,
      deliveryAttemptId,
    );
  } finally {
    if (activeBookkeeper) activeBookkeeper.flush();
    // Preserve checkpoints from confirmed in-flight sends even if a quarantine
    // write causes the cascade to fail after it settles the active workers.
    if (resume) await resume.flush();
  }
  const { sent, ambiguous, failed } = sendResult;
  newsletterMetrics.enter('post');
  const confirmedSent = sent.filter((item) => item.ack !== 'unidentifiable');
  newsletterMetrics.set('emailsSent', confirmedSent.length);
  newsletterMetrics.set('emailsFailed', failed.length);
  newsletterMetrics.set('emailsAmbiguous', ambiguous.length);
  const ambiguousFailed = failed.filter((item) => item.ambiguousDelivery).length;
  const quarantinedThisRun = ambiguous.length + ambiguousFailed;

  // Record an impression only for accepted production sends. Test/QA sends
  // intentionally remain outside the CTR denominator, just like the subject
  // experiment's delivery records.
  if (mode === 'send' && db && confirmedSent.length > 0) {
    const rankingRecords = confirmedSent
      .filter((item) => !item.meta?.isOperatorVerification)
      .filter((item) => item.meta?.rankingDeliveryId && item.meta?.rankingJobs?.length)
      .map((item) => ({
        deliveryId: item.meta.rankingDeliveryId,
        surface: 'newsletter',
        surfaceId: 'newsletter_weekly',
        newsletterId: item.meta.campaignId,
        email: item.recipient?.email,
        variant: item.meta.rankingVariant || 'control',
        affinityProfile: item.meta.rankingAffinityProfile === true,
        jobs: item.meta.rankingJobs,
        sentAt: new Date(),
      }));
    if (rankingRecords.length > 0) {
      try {
        await recordJobEmailImpressions(db, rankingRecords, { mode: JOB_EMAIL_RANKING_IMPRESSIONS_MODE });
      } catch (error) {
        console.warn('⚠️ Newsletter ranking impression persist failed:', error?.message || error);
      }
    }
  }

  const totalForCampaign = alreadySent.size + confirmedSent.length;
  // Emails are now built only for the capped prefix, so emails.length no longer
  // covers the recipients deferred to the next run: count them from the
  // pre-cap unsent audience instead, plus what earlier runs already sent.
  const totalSubscribers = unsentBeforeDailyCap === null
    ? emails.length
    : alreadySent.size + ambiguousForCampaign.size + unsentBeforeDailyCap;
  const totalQuarantined = ambiguousForCampaign.size + quarantinedThisRun;
  console.log(`\u2705 Newsletter: ${confirmedSent.length} confirmed sent, ${quarantinedThisRun} delivery outcomes quarantined as unknown, ${failed.length - ambiguousFailed} failed today | ${totalForCampaign}/${totalSubscribers} confirmed for campaign (${totalQuarantined} unknown)`);

  // Per-user send-time (#3798): the cascade already logs scheduled vs
  // immediate (logProviderSummary/sendEmailCascade); add the by-source split
  // here, reading the authoritative res.scheduledFor the cascade returned
  // (sent[i] === { ...item, ...result }, so .scheduledFor and .meta are both
  // present directly on each entry).
  if (confirmedSent.length > 0) {
    const bySource = { personal: 0, global: 0 };
    let scheduledSentCount = 0;
    for (const item of confirmedSent) {
      if (!item.scheduledFor) continue;
      scheduledSentCount += 1;
      const source = item.meta?.sendTimeSource;
      if (source && bySource[source] !== undefined) bySource[source] += 1;
    }
    console.log(`\ud83d\udcc5 Send-time breakdown: ${confirmedSent.length - scheduledSentCount} immediate, ${scheduledSentCount} scheduled (personal=${bySource.personal}, global=${bySource.global})`);
  }
  if (quarantinedThisRun > 0) {
    console.warn(`\u26a0\ufe0f  ${quarantinedThisRun} delivery outcomes are quarantined as unknown and will not be retried automatically.`);
  }
  const retryableFailed = failed.length - ambiguousFailed;
  if (retryableFailed > 0) {
    console.log(`\u26a0\ufe0f  ${retryableFailed} definite failures will be retried on the next run.`);
  }
  const remaining = Math.max(0, totalSubscribers - totalForCampaign - totalQuarantined);
  if (remaining > 0) {
    console.log(`\u23f3 ${remaining} remaining — run again tomorrow to continue.`);
  }

  const sampleSubject = emails[0]?.payload?.subject || 'N/A';
  await logSend(
    confirmedSent.length,
    sampleSubject,
    confirmedSent.length > 0 ? 'sent' : quarantinedThisRun > 0 ? 'unknown' : 'failed',
    mode === 'send' ? { invocationId: deliveryAttemptId, quarantinedThisRun } : undefined,
  );

  // Track featured article for rotation — only persist on real sends, not test/preview.
  // Pre-2026-05-19 every test send polluted the article history; today's test mode
  // could push 12 entries and overwrite the whole window before any real send.
  // Rotation windows (26 articles / 100 jobs) slide once per CAMPAIGN, not once per
  // resume day (perf-plan email senders, C5): a resume run keeps the history it
  // read, so the windows are not consumed by every daily continuation.
  if (shouldPersistRotation({ mode, confirmedSent: confirmedSent.length, isResume }) && featuredArticle.persistRotation) {
    await featuredArticle.persistRotation();
    newsletterMetrics.count('metaWrites');
  }

  // Track featured jobs for rotation — only persist on real sends, not test/preview
  if (shouldPersistRotation({ mode, confirmedSent: confirmedSent.length, isResume })) {
    const shownSlugs = [...new Set(
      subscriberData.flatMap((sd) => sd.matchedJobs.map((j) => j.slug).filter(Boolean))
    )];
    await saveRecentlyFeaturedJobs(shownSlugs);
    newsletterMetrics.count('metaWrites');
  }

  if (flushScores) await flushScores();
}

// Only run main() when executed directly — allows import for tests / dry-run.
/** `NEWSLETTER_METRICS` line + Job Summary table. Never throws. */
export function emitNewsletterMetrics({ metrics = newsletterMetrics, mode = null, log = console.log } = {}) {
  return emitSenderMetrics(metrics, {
    tag: 'NEWSLETTER',
    date: new Date().toISOString().slice(0, 10),
    mode,
    log,
  });
}

async function runMain() {
  const args = process.argv.slice(2);
  const mode = args.includes('--send') ? 'send'
    : args.includes('--dry-run') ? 'dry-run'
    : args.includes('--test') ? 'test'
    : 'preview';
  try {
    await main();
  } finally {
    // Also when main() returns early or throws: a run that dies midway is the one
    // whose cost the telemetry exists to show.
    emitNewsletterMetrics({ mode });
  }
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  runMain().catch(async (e) => {
    // `process.exit()` salta `beforeExit`: senza questa attesa il ramo di
    // errore butta via gli esiti dei modelli accumulati dalla run \u2014 per lo
    // piu' fallimenti, cioe' il segnale che serve al ledger. I due
    // `await flushScores()` dentro main() coprono solo i percorsi riusciti.
    // Bounded e non-throwing (vedi flushScoresBeforeExit); la guardia serve
    // perche' qui il binding e' popolato da initAI() e resta undefined se
    // ai-models non e' disponibile.
    if (flushScoresBeforeExit) await flushScoresBeforeExit();
    console.error('\u274c Fatal:', e);
    process.exit(1);
  });
}
