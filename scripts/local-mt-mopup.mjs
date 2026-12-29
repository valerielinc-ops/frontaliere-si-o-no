#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * local-mt-mopup.mjs — IN-PROCESS, $0, no-external-API translation MOP-UP tier.
 *
 * Runs AFTER the cascade-based "Phase 2: Translate pending jobs"
 * (relocalize-pending-jobs.mjs) in translate-pending.yml. The cascade burns
 * premium/public-LibreTranslate quota first; whatever it leaves incomplete this
 * step finishes with an unlimited self-hosted engine — Argos Translate loaded as
 * a direct Python library (no HTTP server, no healthcheck race; see
 * scripts/local-mt-translate.py for the engine rationale).
 *
 * It is DECOUPLED from scripts/lib/free-translate.mjs (edited in parallel by
 * another agent) — it shells to Python and never touches the cascade.
 *
 * What it does:
 *   1. Scans data/jobs/by-crawler/*.json for jobs that still need translation,
 *      reusing the EXACT predicate semantics from relocalize-pending-jobs.mjs
 *      (imported isIncomplete + the same needsRetranslation/suppression gate).
 *   2. For each such job, computes which locale title/description fields are
 *      actually MISSING (mirroring isIncomplete's per-locale checks) and builds a
 *      translation request FROM the job's source locale.
 *   3. Runs scripts/local-mt-translate.py ONCE (models loaded once) over the
 *      whole batch via JSONL stdin/stdout.
 *   4. Merges results back into the SAME per-crawler slice files, with the same
 *      safety guards used by relocalize's syncTranslationsToCrawlerFile (never
 *      overwrite a good translation with a source copy, never write empty), then
 *      clears needsRetranslation via the imported reconcileRetranslationState
 *      ONLY when the locale actually became complete.
 *
 * Wall-clock budget (ELAPSED-AWARE, #2212): the effective budget is the SMALLER
 * of (a) LOCAL_MT_TIME_BUDGET_MS, a per-step ceiling fresh from THIS process's
 * start, and (b) the time left until a run-wide deadline (LOCAL_MT_MOPUP_DEADLINE_MS,
 * default 320min) measured from the SHARED run start the cascade published
 * (scripts/lib/translate-run-clock.mjs). Mirroring the cascade's own elapsed-aware
 * budget, this prevents a cascade that overflowed its 250min gate + a fresh full
 * mop-up + commit/scatter/slug/deploy from approaching the 350min job timeout and
 * losing uncommitted incremental writes. Standalone runs without a marker use
 * this process's own start; the workflow requires the marker before any phase.
 *
 * Usage:
 *   node scripts/local-mt-mopup.mjs [--max-jobs N] [--dry-run]
 * Env:
 *   LOCAL_MT_MAX_JOBS          — cap jobs processed (default 2000; --max-jobs wins)
 *   LOCAL_MT_TIME_BUDGET_MS    — per-step wall-clock ceiling (default 280*60*1000)
 *   LOCAL_MT_MOPUP_DEADLINE_MS — run-wide deadline from run start (default 320*60*1000)
 *   LOCAL_MT_PYTHON            — python interpreter (default 'python3')
 *   LOCAL_MT_SEMANTIC_PREWARM_BATCH_SIZE — texts per embedding warm-up batch (default 64)
 *   LOCAL_MT_DRY_RUN=1         — scan + report only, no Python call, no writes
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { descriptionSlotDefect, getRetranslationLocales } from './lib/translation-incomplete.mjs';
import { functionWordLanguage } from './lib/function-word-language.mjs';
import { languageRefreshSlots, trackLanguageRefreshCohort } from './lib/translation-language-refresh.mjs';
import {
  REFRESH_TEXT_REJECTIONS,
  clearRefreshAttempt,
  pruneRefreshAttempts,
  recordRefreshAttempt,
  refreshAttemptState,
  refreshWorkerFailures,
  storedRefreshAttempts,
} from './lib/language-refresh-attempts.mjs';
import { hasMojibake, repairMojibakeText } from './lib/repair-mojibake.mjs';
import { isIncomplete, reconcileRetranslationState } from './relocalize-pending-jobs.mjs';
import {
  isDescriptionSourceCopy,
  isTitleSourceCopy,
  normalizeJobLocale,
  sourceLocaleTextCandidates,
  sourceLocaleTextForTranslation,
  titleLooksUntranslatedForRepair,
} from './lib/job-locale-utils.mjs';
import { fillUnsupportedSourceTitleSlots } from './lib/dedicated-crawler-common.mjs';
import {
  isTitleRepairQueueSlot,
  titleRepairDetectorVerdict,
  titleRepairSourceLang,
} from './lib/untranslated-title-repair.mjs';
import { resolveRunStartMs, markRunStart, recordRunPhase, readRunPhases } from './lib/translate-run-clock.mjs';
import { balanceMarkdownMarkers } from './lib/free-translate.mjs';
import {
  finalizeTranslatedText,
  maskProtectedTokens,
  normalizeGermanGenderForms,
  normalizeProtectedTokenSentinels,
} from './lib/translation-glossary.mjs';
import { buildTrafficPriority, formatPriorityReport, isFreshJob, TRAFFIC_SOURCE_PATH } from './lib/job-traffic-priority.mjs';
import { expandInlineListEntries, isModelMetaAnswer, isStructureFlattenedCopy, MIN_TITLE_CHARS } from './lib/translation-quality.mjs';
import { isTranslationQueueStale } from './lib/translation-queue-age.mjs';
import { translateWithLocalOpusMt } from './lib/local-opus-mt.mjs';
import {
  DEFAULT_LOCAL_MT_SEMANTIC_CACHE_MAX,
  DEFAULT_LOCAL_MT_SEMANTIC_PREWARM_BATCH_SIZE,
  interpretSemanticVerdict,
  judgeLocalMtMeaning,
  prewarmLocalMtMeaning,
  SEMANTIC_VERDICT,
} from './lib/local-mt-semantic-judge.mjs';
import {
  createSemanticRollbackGuard,
  evaluateOverwritePolicy,
  POLICY_VERDICT,
} from './lib/local-mt-semantic-policy.mjs';
import {
  createSemanticCandidateRecorder,
  createSemanticRolloutFromEnv,
  formatSemanticTelemetry,
  semanticBucketOf,
  semanticWriteKind,
} from './lib/local-mt-semantic-rollout.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { recordLocalMtDone, recordLocalMtOutcome } from './lib/local-mt-outcome.mjs';

// `outcomeAttempted`: this process already tried to write its verdict line (even if
// the append failed, so the zero-request fallback must not stand in for it).
// `outcomeLost`: at least one append failed, so the ledger no longer tells the
// whole story and the closing line must NOT be written (the checker then fails).
let outcomeAttempted = false;
let outcomeLost = false;
function recordOutcome(entry) {
  outcomeAttempted = true;
  const written = recordLocalMtOutcome(entry);
  if (!written) outcomeLost = true;
  return written;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const BY_CRAWLER_DIR = path.join(ROOT, 'data', 'jobs', 'by-crawler');
// Keep this outside data/translation-cache/: the latter is a slug-keyed store
// consumed by enrich-compat-orphan-slugs.mjs, which must never interpret a
// negative slot key as an SEO slug.
const NEGATIVE_CACHE_PATH = path.join(ROOT, 'data', 'local-mt-negative-cache.json');
const PY_SCRIPT = path.join(__dirname, 'local-mt-translate.py');
const LOCALES = ['it', 'en', 'de', 'fr'];
const MIN_DESC_CHARS = 120;
const WRITE_GUARD_DECISIONS = [
  'write',
  'skip:candidate-untranslated',
  'skip:candidate-incomplete',
  'skip:semantic-mismatch',
  'skip:semantic-unavailable',
  'skip:semantic-reject',
  'skip:semantic-unclear',
  'skip:semantic-rollback',
  'skip:source-copy',
  'skip:existing-good',
  'skip:finalize-empty',
  'skip:source-locale',
  'skip:empty-raw',
  'skip:no-op',
  'skip:structure-flattened',
];
const SEMANTIC_PREWARM_BATCH_SIZE = Math.max(
  1,
  Number.isFinite(Number(process.env.LOCAL_MT_SEMANTIC_PREWARM_BATCH_SIZE))
    ? Math.floor(Number(process.env.LOCAL_MT_SEMANTIC_PREWARM_BATCH_SIZE))
    : DEFAULT_LOCAL_MT_SEMANTIC_PREWARM_BATCH_SIZE,
);

/**
 * Keep every candidate's two texts resident until its verdict is consumed.
 * The semantic judge's cache is bounded by text, so a block of half the cache
 * capacity is safe even when every source and candidate is unique. Duplicate
 * texts only make the block cheaper; the consumer order remains unchanged.
 */
export function semanticCandidateBlocks(candidates, cacheMax = DEFAULT_LOCAL_MT_SEMANTIC_CACHE_MAX) {
  const requestedMax = Number(cacheMax);
  const maxEntries = Number.isFinite(requestedMax)
    ? Math.max(1, Math.floor(requestedMax))
    : DEFAULT_LOCAL_MT_SEMANTIC_CACHE_MAX;
  const blockSize = Math.max(1, Math.floor(maxEntries / 2));
  const list = Array.isArray(candidates) ? candidates : [];
  const blocks = [];
  for (let offset = 0; offset < list.length; offset += blockSize) {
    blocks.push(list.slice(offset, offset + blockSize));
  }
  return blocks;
}
const OPUS_MT_RESCUE_DECISIONS = new Set([
  'skip:candidate-untranslated',
  'skip:source-copy',
  'skip:structure-flattened',
]);
const NEGATIVE_CACHE_DECISIONS = new Set([
  'skip:candidate-untranslated',
  'skip:candidate-incomplete',
  'skip:source-copy',
  'skip:finalize-empty',
  'skip:no-op',
  'skip:structure-flattened',
]);
const NEGATIVE_CACHE_TTL_MS = Number(process.env.LOCAL_MT_NEGATIVE_CACHE_TTL_MS) || 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_JITTER_MS = Number(process.env.LOCAL_MT_NEGATIVE_CACHE_JITTER_MS) || 6 * 60 * 60 * 1000;
const NEGATIVE_CACHE_VERSION = 'local-mt-v2:glossary-v2';

/**
 * Rollout switch for the language arm of classifyMopupStructure() (workspace issue
 * 16). Default OFF, and OFF does not mean blind: the arm still runs and still
 * counts, it only withholds the write, so a production run can be READ before
 * it is allowed to act. Same repo-variable idiom as
 * TITLE_MISTRANSLATION_QUEUE_CEILING in
 * .github/corpus-workflows/translate-pending.yml, which means flipping it is a
 * one-line PR on the site that reaches the corpus through the `identical`
 * mirror — no admin rights on the corpus repo, and the same one line reverts it.
 */
export function languageAwareOverwriteEnabled(value) {
  return String(value || '0') === '1';
}

const LANG_AWARE_OVERWRITE = languageAwareOverwriteEnabled(process.env.LOCAL_MT_LANG_AWARE_OVERWRITE);

/** Rollout switch for the Opus-MT rescue pass. Default OFF. */
export function opusMtRescueEnabled(value) {
  return String(value || '0') === '1';
}

const OPUS_MT_RESCUE = opusMtRescueEnabled(process.env.LOCAL_MT_OPUSMT_RESCUE);

function negativeCacheTierSignature() {
  return process.env.LOCAL_MT_TIER_SIGNATURE
    || `argos-v1|opus-rescue:${OPUS_MT_RESCUE ? 'on' : 'off'}|lang-aware:${LANG_AWARE_OVERWRITE ? 'on' : 'off'}`;
}

const PYTHON = process.env.LOCAL_MT_PYTHON || 'python3';
// Per-step ceiling: a fresh budget measured from THIS process's start.
const STATIC_TIME_BUDGET_MS = Number(process.env.LOCAL_MT_TIME_BUDGET_MS) || 280 * 60 * 1000;
// Run-wide deadline measured from the run start the cascade published. Bounds the
// mop-up relative to the SAME reference the cascade uses, leaving ~30min under the
// 350min job timeout for commit/scatter/slug/deploy.
const MOPUP_DEADLINE_MS = Number(process.env.LOCAL_MT_MOPUP_DEADLINE_MS) || 320 * 60 * 1000;
// Effective budget is ELAPSED-AWARE (#2212): the smaller of the per-step ceiling
// and the time LEFT until the run-wide deadline. Standalone invocations keep a
// local fallback; the workflow fails closed when its marker is missing.
const RUN_START_MS = resolveRunStartMs();
// When this pass IS the first translation step of the run, RUN_START_MS is its own
// start and the recorded phase begins at 0 — which is the truth we want to see.
const PHASE_START_MS = Date.now();
const TIME_BUDGET_MS = Math.min(
  STATIC_TIME_BUDGET_MS,
  Math.max(0, MOPUP_DEADLINE_MS - (Date.now() - RUN_START_MS)),
);
// Reserve time after the spawn kill for the write phase (see writeReserveMs).
// spawnSync timeout = TIME_BUDGET_MS - WRITE_RESERVE_MS so that when ETIMEDOUT
// fires, Date.now()-started is still < TIME_BUDGET_MS and budgetOk() stays true.
const WRITE_RESERVE_MS = writeReserveMs(TIME_BUDGET_MS, process.env.LOCAL_MT_WRITE_RESERVE_MS);

function parseFlag(name) {
  return process.argv.slice(2).includes(name);
}
function parseOpt(name, fallback) {
  const args = process.argv.slice(2);
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1];
  return fallback;
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

function readNegativeCache(cachePath) {
  const fallback = { version: NEGATIVE_CACHE_VERSION, entries: {} };
  const value = readJson(cachePath);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  // Candidate cache keys and cohort membership have independent versions.
  // A change to translation cache keys must not drop a measurement baseline.
  if (value.refreshCohort) fallback.refreshCohort = value.refreshCohort;
  if (value.version !== NEGATIVE_CACHE_VERSION) return fallback;
  return {
    ...fallback,
    entries: value.entries && typeof value.entries === 'object' ? value.entries : {},
    ...storedRefreshAttempts(value),
  };
}

export function negativeMopupCacheKey({ text, from, to, field, existing = '' }) {
  const existingHash = crypto.createHash('sha256').update(String(existing || '')).digest('hex');
  return crypto.createHash('sha256')
    .update(JSON.stringify({
      version: NEGATIVE_CACHE_VERSION,
      tiers: negativeCacheTierSignature(),
      text: String(text || ''),
      from: String(from || ''),
      to: String(to || ''),
      field: String(field || ''),
      // The same source can be rejected for a different stored value. Include
      // that slot's digest so a real edit is a new attempt instead of inheriting
      // a stale negative decision until the TTL expires, without storing the
      // full existing text in the cache key payload.
      existingHash,
    }))
    .digest('hex');
}

function negativeCacheHas(cache, key, now = Date.now()) {
  const entry = cache.entries[key];
  if (!entry) return false;
  const expiresAt = Date.parse(String(entry.expiresAt || ''));
  if (Number.isFinite(expiresAt)) return now < expiresAt;
  const createdAt = Date.parse(String(entry.createdAt || ''));
  return Number.isFinite(createdAt) && now - createdAt < NEGATIVE_CACHE_TTL_MS;
}

function negativeCacheEntry(key, decision, now = Date.now()) {
  const jitterRange = Math.max(0, NEGATIVE_CACHE_JITTER_MS);
  const digest = crypto.createHash('sha256').update(String(key)).digest();
  const jitter = jitterRange > 0
    ? (digest.readUInt32BE(0) % (jitterRange * 2 + 1)) - jitterRange
    : 0;
  const createdAt = new Date(now).toISOString();
  return {
    decision,
    createdAt,
    expiresAt: new Date(now + NEGATIVE_CACHE_TTL_MS + jitter).toISOString(),
  };
}

/**
 * Same gate relocalize-pending-jobs.mjs uses to decide a job needs work, minus
 * the cross-file sourceChangedSinceSuppression nuance which is irrelevant here
 * (we never advance the give-up counter — this is a best-effort mop-up). A job is
 * in scope when it is flagged for retranslation OR has incomplete locale
 * coverage, and is NOT currently suppressed.
 */
export function needsWork(job) {
  if (job.localeMismatchSuppressed) return false;
  if (job.needsRetranslation) return true;
  return isIncomplete(job);
}

/**
 * The free mopup's starvation-priority class: a non-source locale description
 * that still serves one of the job's canonical source representations. Keep
 * this predicate beside missingSlots() so the queue lane and the request lane
 * cannot disagree about which slot is a source-copy repair.
 */
function isSourceCopyDescriptionSlot(job, { locale, field }) {
  if (field !== 'description') return false;
  const existing = String((job.descriptionByLocale || {})[locale] || '').trim();
  return sourceLocaleTextCandidates(job, 'description').some((source) =>
    source.length >= MIN_DESC_CHARS && isDescriptionSourceCopy(existing, source));
}

/**
 * Keep the negative cache's cap protection for normal retries, but let a
 * source-copy description that has stayed in the translation queue past the
 * audit's stale threshold reach the source-copy priority lane again. The
 * shared age predicate is deliberate: a slot cannot be called stale by the
 * audit while remaining permanently invisible to the repair lane.
 */
function negativeCacheBlocksMopupSlot(cache, key, { job, locale, field }, now) {
  if (!negativeCacheHas(cache, key, now)) return false;
  if (
    field === 'description'
    && isSourceCopyDescriptionSlot(job, { locale, field })
    && isTranslationQueueStale(job, now)
  ) {
    return false;
  }
  return true;
}

/**
 * For a job in scope, return the list of { locale, field } slots that are
 * actually missing/inadequate and should be (re)translated from the source
 * locale. Same per-locale verdict as isIncomplete(), at field granularity — we
 * only fill genuinely-bad slots so we never clobber a good existing translation.
 *
 * Title also goes through titleLooksUntranslated() — the same lexicon-based
 * detector mark-mistranslated-jobs.mjs uses to set needsRetranslation. Without
 * it, a title that is PRESENT and long enough (so the length/copy checks below
 * pass) but still partially source-language (binnen-i, compound-residue,
 * function-word/orthography leftovers, token-overlap) was invisible here: it
 * never reached this free/unlimited tier and sat exclusively on the
 * quota-capped AI cascade (issue #6354), which is 81.5% of the flagged
 * backlog on the 2026-08-18 snapshot.
 */
export function missingSlots(job) {
  const titleSrcLang = mopupSourceLang(job, 'title');
  const descriptionSrcLang = mopupSourceLang(job, 'description');
  const tbl = job.titleByLocale || {};
  const dbl = job.descriptionByLocale || {};
  const sourceTitle = mopupSourceText(job, 'title', MIN_TITLE_CHARS);
  const sourceDescCandidates = sourceLocaleTextCandidates(job, 'description');
  const slots = [];
  const pending = job.needsRetranslationLocales ?? getRetranslationLocales(job);

  for (const locale of pending ?? LOCALES) {
    const title = (tbl[locale] || '').trim();
    const desc = (dbl[locale] || '').trim();

    if (locale !== titleSrcLang) {
      // Title missing, too short, or an untranslated copy of the source title —
      // these three need a meaningful sourceTitle to compare against, so they
      // stay gated on the floor. titleLooksUntranslated() is lexical and does
      // NOT depend on the source title's length (mirrors the un-gated call in
      // mark-mistranslated-jobs.mjs's titleOffence(), the sibling that sets the
      // SAME needsRetranslation flag this loop drains) — gating it on
      // MIN_TITLE_CHARS would silently exempt any job whose source title is
      // shorter than the floor from the lexical check too (issue #6539).
      const tooShortOrCopy = sourceTitle.length >= MIN_TITLE_CHARS &&
        (title.length < MIN_TITLE_CHARS || isTitleSourceCopy(title, sourceTitle));
      const lexicallyUntranslated = titleRepairDetectorVerdict({ job, locale, title }).untranslated;
      // A model's refusal or request for the input sitting in the slot (the
      // same verdict as isIncomplete): long, not a copy, lexically "English".
      if (tooShortOrCopy || lexicallyUntranslated || isModelMetaAnswer(title, sourceTitle)) {
        slots.push({ locale, field: 'title' });
      }
    }

    if (locale !== descriptionSrcLang) {
      // Description missing, too short, or an untranslated copy of the source
      // desc — plus every other reason the completeness predicate keeps the job
      // flagged for (wrong language, broken encoding, thin, repetition). Without
      // the shared verdict those jobs stayed queued with no slot to fill.
      const translatableSources = sourceDescCandidates.filter((source) => source.length >= MIN_DESC_CHARS);
      const descriptionNeedsRepair = translatableSources.length > 0 && (
        translatableSources.some((source) =>
          desc.length < MIN_DESC_CHARS
          || isDescriptionSourceCopy(desc, source)
          || isStructureFlattenedCopy(source, desc)
          || isModelMetaAnswer(desc, source))
        || descriptionSlotDefect(job, locale) !== ''
      );
      if (descriptionNeedsRepair) {
        slots.push({ locale, field: 'description' });
      }
    }
  }
  return slots;
}

/**
 * Protected TOKENS — the mop-up's half of the guard, applied BEFORE the batch is
 * handed to Python.
 *
 * Handed the raw DACH gender code, a machine translator is free to read the
 * letters as words and does: live IT titles came back as
 * "(lunedì/mercoledì/d)" (m→Monday, w→Wednesday). Argos is no different from the
 * HTTP cascade (free-translate.mjs) or the local providers
 * (job-localization-pipeline.mjs) in this respect — and since this tier produces
 * the BULK of the mop-up-translated corpus, leaving it unmasked would keep the
 * defect alive on the highest-volume writer while the other two were fixed.
 *
 * `maskProtectedTokens` returns the input byte-identical when there is nothing
 * to protect, so the JSONL payload handed to Python is unchanged for the
 * overwhelming majority of requests.
 *
 * Keep this deliberately conservative: only explicit German gender forms are
 * collapsed, never an arbitrary slash-separated pair of professions.
 *
 * @param {string} text
 * @returns {string}
 */
function masculineGermanTitleLegacy(text) {
  // Normalize only explicit job-title gender forms.
  return String(text ?? '')
    .replace(/\b(\p{L}[\p{L}-]*?)mann\/\1in\b/giu, '$1mann')
    .replace(/\b(\p{L}[\p{L}-]*)frau(?:\/-?|[-_])mann\b/giu, '$1mann')
    .replace(/\b(\p{L}[\p{L}-]*)mann(?:\/-?|[-_])frau\b/giu, '$1mann')
    .replace(/\b(\p{L}[\p{L}-]*)[/:*_]-?in(?:nen)?\b/giu, '$1')
    .replace(/\b(\p{L}[\p{L}-]*)\/\1in\b/giu, '$1')
    .replace(/\b(\p{L}[\p{L}-]*)\*([rR])\b/giu, (_match, stem, ending) => `${stem}${ending}`);
}

const GERMAN_GENDER_STEM_SUFFIX_RE = /(?:er|ent|ant|ist|eur|ier|olog|agog|arzt|ärzt|är|fach|kraft|person|meister|leiter|kolleg|student|koch|chef|coach|expert|and|at|or|wirt|ling)$/iu;

function isLikelyGermanGenderStem(stem) {
  const value = String(stem || '');
  return value.length >= 3
    && /^[-\p{L}]+$/u.test(value)
    && GERMAN_GENDER_STEM_SUFFIX_RE.test(value);
}

/**
 * Keep the broad legacy normalizer behind a small morphology guard. Slash
 * forms are retained for compatibility with X/in; the ambiguous :in, *in and
 * _in spellings must also look like a German occupational noun before they
 * are collapsed.
 */
export function masculineGermanTitle(text) {
  const skipped = [];
  const guarded = String(text ?? '').replace(
    /\b(\p{L}[\p{L}-]*)([/:*_])-?in(?:nen)?\b/giu,
    (match, stem, separator) => {
      if (separator === '/' || isLikelyGermanGenderStem(stem)) return match;
      const token = 'QZSKIP' + skipped.length + 'QZ';
      skipped.push([token, match]);
      return token;
    },
  );
  let normalized = masculineGermanTitleLegacy(guarded);
  for (const [token, original] of skipped) normalized = normalized.replace(token, original);
  return normalized;
}

function normalizeArgosText(text, from, field) {
  return field === 'title' && String(from).toLowerCase().startsWith('de')
    ? normalizeGermanGenderForms(masculineGermanTitle(text))
    : text;
}

function prepareArgosRequestText(text, from, field) {
  return field === 'description' ? expandInlineListEntries(text) : normalizeArgosText(text, from, field);
}

/**
 * @returns {{ request: {id: string, text: string, from: string, to: string},
 *             protectedTokens: Array }}
 */
export function buildMopupRequest({ id, text, from, to, field = 'title' }) {
  const sourceText = prepareArgosRequestText(text, from, field);
  const { text: masked, tokens: protectedTokens } = maskProtectedTokens(sourceText, { protectTitleLocation: field === 'title' });
  return { request: { id, text: masked, from, to }, protectedTokens };
}

/**
 * The SAME single exit transform the other two translation entry points use —
 * `finalizeTranslatedText` (restore protected tokens in the target locale's
 * display form → protected-term glossary → placeholder strip) — reached by a
 * CALL, not by a re-implementation, so the three writers into the published
 * corpus cannot drift.
 *
 * Markdown-marker balancing runs first, exactly as in the cascade's finalize():
 * the raw Argos output leaks orphan `**` as literal markers.
 *
 * `fieldType` scopes the glossary's broad single-word fallbacks (and the
 * dropped-token re-append) to titles only, so a description body's legitimate
 * prose is never rewritten.
 *
 * @returns {string} '' when nothing meaningful survives — the caller skips the write.
 */
export function finalizeMopupTranslation({
  sourceText,
  rawText,
  targetLang,
  fieldType = 'title',
  protectedTokens = [],
}) {
  const finalized = finalizeTranslatedText({
    sourceText,
    translatedText: balanceMarkdownMarkers(String(rawText ?? ''), { sourceText }),
    targetLang,
    fieldType,
    protectedTokens,
  }).trim();
  // Argos itself writes «societÃ» for «società» (the model learned it from
  // mis-encoded text): stored as is, the completeness predicate flags the slot
  // again right after the repair.
  return hasMojibake(finalized) ? repairMojibakeText(finalized, targetLang).trim() : finalized;
}

function isProtectedSourceCopy(sourceText = '', candidate = '') {
  const maskedCandidate = maskProtectedTokens(candidate).text;
  const candidateWithoutValidSentinels = maskedCandidate.replace(
    /z[\s._·•\-]*q[\s._·•\-]*x[\s._·•\-]*\d{1,3}[\s._·•\-]*x[\s._·•\-]*q[\s._·•\-]*z/giu,
    '',
  );
  const hasMangledSentinel = normalizeProtectedTokenSentinels(candidateWithoutValidSentinels)
    !== candidateWithoutValidSentinels;
  if (!hasMangledSentinel) return false;

  const normalize = (value) => normalizeProtectedTokenSentinels(maskProtectedTokens(value).text)
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const source = normalize(sourceText);
  const output = normalize(candidate);
  return Boolean(source && output && source === output);
}

/**
 * The write loop's REJECTION CHAIN, in one place, so the thing that decides
 * whether an Argos output reaches the corpus is a single callable instead of a
 * sequence of inline `continue`s only main() can reach.
 *
 * Extracted for the reject audit (workspace issue 13): the pipeline drops ~96%
 * of the Argos outputs it successfully produces and no caller could observe
 * WHICH guard did it — the drops are silent and un-instrumented. An audit that
 * re-implemented this chain would be measuring a gate that does not exist, so
 * both main() below and scripts/research/argos-reject-audit.mjs call this.
 *
 * Order and semantics are byte-faithful to the previous inline chain, except
 * for the language-aware arm of the existing-value guard — see below.
 *
 * @returns {{decision: string, incoming: string, sourceText: string,
 *   normalizedSourceText: string, existing: string, languageDriven: boolean}}
 *   decision is 'write' or one of 'skip:source-locale' | 'skip:empty-raw' |
 *   'skip:finalize-empty' | 'skip:source-copy' | 'skip:existing-good' |
 *   'skip:candidate-untranslated'. languageDriven marks the decisions the
 *   language arm made, the ones the rollout switch gates.
 *
 * `base.sourceText` stays unchanged for persistence; `base.normalizedSourceText`
 * is comparison-only. Neither may be written into `job.title` or
 * `job.titleByLocale[srcLang]` by the caller.
 */
/**
 * Il nome con cui questo entry point chiede la sua politica di corsia.
 *
 * La politica vera (`freshFirst: true`) sta in `TRAFFIC_PRIORITY_LANES` dentro
 * `scripts/lib/job-traffic-priority.mjs`: qui si dichiara solo CHI siamo. Prima
 * la scelta era un `freshFirst: true` letterale dentro `main()`, osservabile
 * solo da una regex sul sorgente di questo file (issue #7361).
 *
 * Perche' accesa QUI e solo qui. Questo e' il percorso gratuito — Argos locale,
 * cap 6.000 job per esecuzione, cinque esecuzioni al giorno — cioe' l'unico che
 * abbia la capacita' per il vincolo delle 24 ore: contro un ingresso di ~1.421
 * annunci al giorno la coorte fresca sta dentro un singolo passaggio e non
 * affama le altre due corsie. Il cascade AI (`relocalize-pending-jobs.mjs`) la
 * lascia spenta apposta: processa 53 job in 90 minuti per deadline, quindi una
 * testa fresca da 1.308 job gli mangerebbe ogni slot di ogni run senza nemmeno
 * smaltirla.
 */
export const MOPUP_TRAFFIC_LANE = 'local-mt-mopup';

/**
 * L'ordinamento del mop-up, estratto da `main()` perche' le opzioni che passa
 * siano OSSERVABILI da un test con uno spy invece che da una regex sul file.
 *
 * `cap` e' lo stesso numero con cui la libreria taglia `selected`: e' un taglio
 * solo, quindi il tetto della testa fresca (`freshHeadCeiling`) e la fetta
 * realmente presa non possono piu' divergere. Serve perche' se un re-crawl
 * completo o una rigenerazione del dataset resetta `firstSeenAt` in massa, la
 * coorte fresca supera il cap e senza quel numero si prenderebbe ogni slot del
 * passaggio, lasciando zero slot alla riserva oldest-first.
 */
export function orderMopupJobsByTraffic(jobs, popularity, cap, { priorityOf } = {}) {
  const options = { cap, lane: MOPUP_TRAFFIC_LANE };
  if (typeof priorityOf === 'function') {
    options.priorityOf = priorityOf;
    // Source-copy descriptions are a free, deterministic repair lane. When
    // they are stale, they must not remain behind the fresh head forever;
    // fresh source copies still stay in that head by the shared ordering rule.
    options.priorityBeforeFresh = true;
  }
  return buildTrafficPriority(jobs, popularity, options);
}

/**
 * L'ordine in cui il batch arriva al worker Argos: prima le descrizioni source-copy
 * selezionate, poi i titoli, poi le altre descrizioni, ciascun gruppo nell'ordine
 * di traffico deciso da `orderMopupJobsByTraffic`.
 *
 * PERCHE'. `scripts/local-mt-translate.py` traduce le unita' nell'ordine in cui
 * le legge (dedup in un dict, poi una coda FIFO del thread pool) e quando il
 * timeout del passo lo uccide restano scritte solo le richieste gia' complete.
 * Costruito job per job, il batch alternava un titolo (una riga, un'unita') e
 * la sua descrizione (in media ~9 unita'): misurato sul run translate-pending
 * 36779310211 del corpus (2026-10-01), 16.990 richieste e 152.736 unita', il
 * worker ucciso a 150 minuti con 4.749 richieste fatte. I titoli dei job oltre
 * quel punto non partivano mai, mentre il ratchet del sito
 * (tests/job-locale-consistency.test.ts, titoli non tradotti) e' salito dal
 * 31,54% al 34,46% in un giorno con ~3.200 slot titolo nuovi in coda.
 *
 * Un titolo costa una sola unita': dopo la corsia source-copy, quelli dei job
 * selezionati finiscono nei primi minuti e le descrizioni normali usano il tempo
 * che resta. Nessun job entra o esce dalla selezione: cambia solo l'ordine dentro
 * il batch.
 *
 * @param {Array<{ id: string }>} requests nell'ordine dei job selezionati
 * @param {(request: { id: string }) => string | undefined} fieldOf il campo
 *   ('title' | 'description') a cui la richiesta scrive
 * @param {(request: { id: string }) => boolean} [isOverwrite] vero per un
 *   titolo che sostituirebbe un valore ben formato (vedi isOverwriteSlot): va
 *   dopo i titoli vuoti o rotti, perche' la sua scrittura e' limitata dal tetto
 *   del rollout e spenta dal rollback della run, quella di un riempimento no
 * @param {(request: { id: string }) => boolean} [isSourceCopyDescription] vero
 *   per una descrizione ancora identica al testo sorgente: questi slot sono la
 *   riparazione gratuita piu' vecchia e non devono restare dietro alla coda titoli
 * @returns {Array<{ id: string }>} stessi oggetti, source-copy descriptions first
 */
export function orderMopupRequestsTitleFirst(
  requests,
  fieldOf,
  isOverwrite = () => false,
  isSourceCopyDescription = () => false,
) {
  const sourceCopyDescriptions = [];
  const titles = [];
  const overwriteTitles = [];
  const others = [];
  for (const request of requests) {
    if (fieldOf(request) === 'description' && isSourceCopyDescription(request)) sourceCopyDescriptions.push(request);
    else if (fieldOf(request) !== 'title') others.push(request);
    else (isOverwrite(request) ? overwriteTitles : titles).push(request);
  }
  return [...sourceCopyDescriptions, ...titles, ...overwriteTitles, ...others];
}

/** Wrong-language bodies retranslated per pass (LOCAL_MT_LANGUAGE_REFRESH_MAX_SLOTS). */
const LANGUAGE_REFRESH_MAX_SLOTS = Number(process.env.LOCAL_MT_LANGUAGE_REFRESH_MAX_SLOTS ?? 60);

/**
 * The requests of the language refresh, most read jobs first, registered in
 * `targets`. A slot the main queue already holds is not asked twice.
 */
export function queueLanguageRefresh({ candidates, popularity, maxSlots, targets, negativeCache, now, nextId = 0, allSlicesSeen = false }) {
  const taken = new Set([...targets.values()]
    .map((target) => `${target.file}#${target.jobIdx}#${target.locale}#${target.field}`));
  const byJob = new Map(candidates.map((candidate) => [candidate.job, candidate]));
  const ordered = maxSlots > 0
    ? orderMopupJobsByTraffic(candidates.map((candidate) => candidate.job), popularity, candidates.length).selected
    : [];
  const slotKey = (job, { locale, field, sourceLang }) => {
    const view = { ...job, sourceLang };
    const source = mopupSourceText(view, field, MIN_DESC_CHARS);
    const negativeCacheKey = negativeMopupCacheKey({
      text: prepareArgosRequestText(source, sourceLang, field),
      from: sourceLang,
      to: locale,
      field,
      existing: String(job.descriptionByLocale?.[locale] || '').trim(),
    });
    return { view, source, negativeCacheKey };
  };
  // A count that matches no slot belongs to nothing any more, but only when
  // `candidates` covers every slice: a slice left unread keeps its counts.
  const pruned = allSlicesSeen && negativeCache?.attempts
    ? pruneRefreshAttempts(negativeCache, new Set(candidates.flatMap(
      ({ job, slots }) => slots.map((slot) => slotKey(job, slot).negativeCacheKey),
    )))
    : 0;
  const requests = [];
  const jobs = [];
  let id = nextId;
  let deferred = maxSlots > 0 ? 0 : candidates.reduce((sum, candidate) => sum + candidate.slots.length, 0);
  let waiting = 0;
  let exhausted = 0;
  for (const job of ordered) {
    const { file, jobIdx, slots } = byJob.get(job);
    for (const { locale, field, sourceLang } of slots) {
      if (taken.has(`${file}#${jobIdx}#${locale}#${field}`)) continue;
      const { view, source, negativeCacheKey } = slotKey(job, { locale, field, sourceLang });
      const attempts = refreshAttemptState(negativeCache, negativeCacheKey, now);
      if (attempts === 'exhausted') { exhausted += 1; continue; }
      if (attempts === 'waiting') { waiting += 1; continue; }
      if (negativeCacheHas(negativeCache, negativeCacheKey, now)) continue;
      if (requests.length >= maxSlots) {
        deferred += 1;
        continue;
      }
      const requestId = `r${id++}`;
      const { request, protectedTokens } = buildMopupRequest({ id: requestId, text: source, from: sourceLang, to: locale, field });
      requests.push(request);
      targets.set(requestId, {
        file, jobIdx, job: view, locale, field, request, protectedTokens, negativeCacheKey,
        overwrite: false, sourceCopyDescription: false, languageRefresh: true, refreshSourceLang: sourceLang,
      });
      jobs.push({ file, jobIdx });
    }
  }
  return { requests, jobs, deferred, waiting, exhausted, pruned };
}

/**
 * Quanta della coorte fresca (<24h) la corsia freschezza vede davvero.
 *
 * PERCHE' ESISTE (issue #7362). La corsia mette in testa i job piu' giovani di
 * FRESH_WINDOW_MS, ma li ordina DENTRO `candidates`, e `candidates` non e' la
 * coda pending: e' `needsWork(job) && missingSlots(job).length > 0`. Un annuncio
 * nuovo che e' pending ma non ricade in quel predicato — flaggato ma senza uno
 * slot che questa corsia sappia riempire, oppure zittito da
 * `localeMismatchSuppressed` — non entra nell'insieme, quindi la testa non lo
 * tocca: il numero che la corsia promette di muovere (quota di job <24h ancora
 * pending) si sposta MENO di quanto la testa suggerisce. La copertura non era
 * mai stata misurata, e senza un numero nel log resta invisibile.
 *
 * Un contatore e non una seconda passata: `main()` calcola gia' `needsWork()` e
 * `missingSlots()` per ogni job scansionato, e `missingSlots()` gira
 * `titleLooksUntranslated()` per locale — rifarlo su tutto il corpus per contare
 * costerebbe quanto la scansione stessa. Il meter osserva quello che la
 * scansione ha gia' deciso; se il chiamante non glielo passa (un test, per
 * esempio) se lo calcola da se' con gli STESSI predicati, mai con una copia.
 *
 * `isFreshJob()` arriva dalla libreria della corsia apposta: la coorte misurata
 * qui deve essere la stessa che l'ordinamento mette in testa, futuro-datati
 * esclusi compresi.
 *
 * @param {{ now?: number }} [opts]
 */
export function createFreshCoverageMeter({ now = Date.now() } = {}) {
  const counts = {
    scanned: 0, fresh: 0, pending: 0, covered: 0,
    // I due motivi per cui un job fresco PENDING resta fuori dai candidates.
    // Separati perche' dicono cose opposte su cosa farci: il primo e' una
    // sorgente rotta a monte (nessuna corsia di traduzione puo' ripararla), il
    // secondo e' un flag che nessuno ha riconciliato. Un solo numero
    // aggregato li confonderebbe e la copertura parziale resterebbe
    // inspiegata — misurato sulla coda del 2026-09-05: 195/260, 23 + 42.
    sourceIncomplete: 0,
    flagOnly: 0,
    suppressed: 0,
  };
  return {
    /**
     * @param {object} job
     * @param {{ inScope?: boolean, slotCount?: number }} [observed] quanto la
     *   scansione ha gia' calcolato per questo job; omesso = ricalcolato qui.
     */
    observe(job, observed = {}) {
      counts.scanned++;
      if (!isFreshJob(job, now)) return;
      counts.fresh++;
      if (job?.localeMismatchSuppressed) counts.suppressed++;
      const inScope = observed.inScope ?? needsWork(job);
      if (!inScope) return;
      counts.pending++;
      const slotCount = observed.slotCount ?? missingSlots(job).length;
      if (slotCount > 0) { counts.covered++; return; }
      // `isIncomplete()` costa, ma qui gira solo sui freschi gia' pending e
      // gia' senza slot — decine di job, non il corpus.
      if (isIncomplete(job)) counts.sourceIncomplete++;
      else counts.flagOnly++;
    },
    stats() {
      return { ...counts };
    },
  };
}

/**
 * Time kept after the worker for the write loop (guards + semantic judge per
 * candidate), out of the phase budget.
 *
 * It was a fixed 5 minutes, sized when the worker returned ~4000 results. With
 * the batched worker the first run (corpus 37397114200, 2026-10-06) returned
 * 5279 results in Phase 2a and the loop hit the budget after 90 slice files
 * («Time budget reached — stopping before remaining files»), again in Phase
 * 2c after 70: the translations were done and stayed unwritten until a later
 * pass. A quarter of the phase budget, between 5 and 15 minutes: 15 for the
 * 75-minute bulk pass, ~9 for a 35-minute mop-up. `override` is
 * LOCAL_MT_WRITE_RESERVE_MS.
 */
export function writeReserveMs(timeBudgetMs, override) {
  const forced = Number(override);
  if (Number.isFinite(forced) && forced > 0) return forced;
  const quarter = Math.floor((Number(timeBudgetMs) || 0) / 4);
  return Math.min(15 * 60 * 1000, Math.max(5 * 60 * 1000, quarter));
}

/**
 * Title-source evidence can differ from `job.sourceLang`, which describes the
 * body. Keep this override scoped to title work; descriptions retain the stored
 * body locale. The shallow source view lets the existing locale-text helpers
 * select the title's source slot without mutating the job.
 */
function mopupSourceLang(job, field) {
  return field === 'title'
    ? titleRepairSourceLang(job)
    : normalizeJobLocale(job?.sourceLang) || 'it';
}

function mopupSourceJob(job, field) {
  if (field !== 'title') return job;
  const sourceLang = mopupSourceLang(job, field);
  const bodyLang = normalizeJobLocale(job?.sourceLang) || 'it';
  return sourceLang === bodyLang ? job : { ...job, sourceLang };
}

function mopupSourceTextCandidates(job, field) {
  return sourceLocaleTextCandidates(mopupSourceJob(job, field), field);
}

function mopupSourceText(job, field, minLength) {
  return sourceLocaleTextForTranslation(mopupSourceJob(job, field), field, minLength);
}

/**
 * True when the stored value of a slot is too short or a copy of the source:
 * replacing it is a repair. A stored value that is NOT bad can only be replaced
 * by the language arm, i.e. it is an overwrite. One definition for the write
 * guard below and for the queue (isOverwriteSlot), so the two cannot disagree
 * on which slots the overwrite cap governs.
 */
function existingSlotIsBad({ field, existing, normalizedSourceText, normalizedSourceTexts = null }) {
  const sources = Array.isArray(normalizedSourceTexts) && normalizedSourceTexts.length > 0
    ? normalizedSourceTexts
    : [normalizedSourceText];
  return existing.length < (field === 'title' ? MIN_TITLE_CHARS : MIN_DESC_CHARS)
    || (field === 'title'
      ? sources.some((source) => isTitleSourceCopy(existing, source))
      : sources.some((source) => isDescriptionSourceCopy(existing, source)
        || isStructureFlattenedCopy(source, existing)));
}

/**
 * Would a write to this queued slot be an OVERWRITE (a language-driven
 * replacement of a stored, well-formed title)? Those writes are bounded by the
 * semantic rollout (LOCAL_MT_SEMANTIC_MAX_OVERWRITES per process) and switched
 * off by the run rollback, so the queue only sends Argos as many of them as can
 * actually be written. Same predicate as classifyMopupStructure()'s
 * `existing && !existingIsBad`, evaluated before translating.
 */
export function isOverwriteSlot(job, { locale, field }) {
  if (field !== 'title') return false;
  const srcLang = mopupSourceLang(job, field);
  if (locale === srcLang) return false;
  const existing = String(job.titleByLocale?.[locale] || '').trim();
  if (!existing) return false;
  const rawSourceTexts = mopupSourceTextCandidates(job, 'title');
  const normalizedSourceTexts = rawSourceTexts.map((source) => normalizeArgosText(source, srcLang, 'title'));
  return !existingSlotIsBad({
    field,
    existing,
    normalizedSourceText: normalizedSourceTexts[0] || '',
    normalizedSourceTexts,
  });
}

/**
 * Whether a slot should remain in the Argos request batch.
 *
 * Normal fills/repairs, including descriptions, stay on Argos. Only an
 * existing-good title that the shared Codex title-lane predicate admits is
 * reserved for that lane; non-admitted title overwrites keep all Argos guards.
 * The title lane scans the same admitted slots without an attempt-count or
 * per-announcement admission filter; `attemptState` only orders retries, and
 * its deadline defers an unchanged slot to the next Codex run.
 */
export function shouldQueueArgosSlot(job, { locale, field }) {
  if (!isOverwriteSlot(job, { locale, field })) return true;
  const existing = String(job.titleByLocale?.[locale] || '').trim();
  return !isTitleRepairQueueSlot({ job, locale, title: existing });
}

/**
 * Apply the request-level admission filters before assigning a job to the
 * source-copy priority lane. A recent cached or title-lane handoff slot is
 * still a `missingSlot()`, but it cannot produce an Argos request and must not
 * make its job consume the bounded selection cap. The sole cache exception is
 * a queue-stale source-copy description, which the shared predicate admits for
 * a bounded retry.
 */
export function queueableMopupSlots(job, slots, negativeCache, now = Date.now()) {
  if (!Array.isArray(slots)) return [];
  const tbl = job.titleByLocale || {};
  const dbl = job.descriptionByLocale || {};
  const sourceTitle = mopupSourceText(job, 'title', MIN_TITLE_CHARS);
  const sourceDesc = mopupSourceText(job, 'description', MIN_DESC_CHARS);
  const cache = negativeCache && typeof negativeCache === 'object' && negativeCache.entries
    && typeof negativeCache.entries === 'object'
    ? negativeCache
    : { entries: {} };

  return slots.filter(({ locale, field }) => {
    const srcLang = mopupSourceLang(job, field);
    const text = field === 'title' ? sourceTitle : sourceDesc;
    if (!text) return false;
    const normalizedText = prepareArgosRequestText(text, srcLang, field);
    const existing = field === 'title'
      ? String(tbl[locale] || '').trim()
      : String(dbl[locale] || '').trim();
    const negativeCacheKey = negativeMopupCacheKey({
      text: normalizedText,
      from: srcLang,
      to: locale,
      field,
      existing,
    });
    if (negativeCacheBlocksMopupSlot(cache, negativeCacheKey, { job, locale, field }, now)) return false;
    return shouldQueueArgosSlot(job, { locale, field });
  });
}

/**
 * How many overwrite slots this pass hands to Argos.
 *
 * WHY. On the corpus run 37272320066 (2026-10-05) Phase 2a translated 4166
 * requests and wrote 1227: 2847 were overwrite candidates of which 16 were
 * written (the rollout cap is 100 per process, and the run rollback tripped
 * after 116 judged), and Phase 2c re-queued the same titles and wrote 0 of
 * 3015. Every withheld candidate cost a translation and displaced a fill.
 *
 * - rollback already tripped earlier in this run (Phase 2a for Phase 2c): 0,
 *   the arm is off for the rest of the run;
 * - kill-switch off: the shadow sample is bounded by the cap, so the cap;
 * - enforcing: the cap times `factor`, because the judge accepts only a share
 *   of the candidates (16 of 116 on that run) and the rest stay unwritten.
 */
export function overwriteQueueBudget({ overwritesEnabled, maxOverwrites, rollbackTripped = false, factor = 4 }) {
  if (rollbackTripped) return 0;
  const cap = Math.max(0, Math.floor(Number(maxOverwrites) || 0));
  if (!overwritesEnabled) return cap;
  return cap * Math.max(1, Math.floor(Number(factor) || 1));
}

// Run-scoped memory of the overwrite rollback (#9676), so Phase 2c does not
// translate again the overwrite titles Phase 2a's rollback already withheld.
// Keyed on the run start: a stale file from another run is ignored.
const ROLLBACK_MARKER_PATH = path.join(
  process.env.RUNNER_TEMP || os.tmpdir(),
  'translate-pending-local-mt-overwrite-rollback.json',
);

export function readOverwriteRollback(runStartMs, markerPath = ROLLBACK_MARKER_PATH) {
  try {
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf-8'));
    return marker?.runStartMs === runStartMs && marker?.tripped === true ? marker : null;
  } catch {
    return null;
  }
}

export function recordOverwriteRollback(runStartMs, status, markerPath = ROLLBACK_MARKER_PATH) {
  if (!status?.tripped) return;
  try {
    fs.writeFileSync(markerPath, JSON.stringify({
      runStartMs,
      tripped: true,
      reason: status.reason,
      observed: status.observed,
      regressions: status.regressions,
    }), 'utf-8');
  } catch {
    // Best-effort: without the marker Phase 2c only spends its overwrite budget.
  }
}

/** A replacement this much shorter than its source has lost part of the ad. */
const REFRESH_MIN_LENGTH_RATIO = 0.6;

function languageRefreshDefect({ job, locale, incoming, sourceText }) {
  if (functionWordLanguage(incoming) !== locale) return 'wrong-language';
  if (incoming.length < REFRESH_MIN_LENGTH_RATIO * sourceText.length) return 'truncated';
  return descriptionSlotDefect({
    ...job,
    descriptionByLocale: { ...job.descriptionByLocale, [locale]: incoming },
  }, locale);
}

/**
 * The structural half of the write guard: empty-raw → finalize-empty →
 * source-copy → existing-good → language arm. It answers "is this candidate
 * well-formed and allowed to fill/replace the slot?" and does NOT read meaning.
 * A `write` here is only a candidate for the semantic gate: callers that
 * mutate a job must go through commitMopupCandidate() (async judge) or pass a
 * `semanticVerdict` to classifyMopupWrite().
 * The OpusMT rescue pre-selection and the reject audit use it directly,
 * because they study the structural chain.
 */
export function classifyMopupStructure({
  job,
  locale,
  field,
  rawText,
  protectedTokens = [],
  langAware = true,
  languageRefresh = false,
}) {
  const srcLang = mopupSourceLang(job, field);
  const bag = field === 'title' ? 'titleByLocale' : 'descriptionByLocale';
  const rawSourceTexts = mopupSourceTextCandidates(job, field);
  const rawSourceText = mopupSourceText(job, field, field === 'title' ? MIN_TITLE_CHARS : MIN_DESC_CHARS);
  const normalizedSourceTexts = rawSourceTexts.map((source) => normalizeArgosText(source, srcLang, field));
  const normalizedSourceText = normalizeArgosText(rawSourceText, srcLang, field);
  const existing = String(job[bag]?.[locale] || '').trim();
  const base = { incoming: '', sourceText: rawSourceText, normalizedSourceText, existing };

  if (locale === srcLang) return { ...base, decision: 'skip:source-locale' };

  const raw = String(rawText || '').trim();
  if (!raw) return { ...base, decision: 'skip:empty-raw' };

  const incoming = finalizeMopupTranslation({
    sourceText: normalizedSourceText,
    rawText: raw,
    targetLang: locale,
    fieldType: field,
    protectedTokens,
  });
  if (!incoming) return { ...base, decision: 'skip:finalize-empty' };

  // Never write a value that is just a copy of the source (would re-flag).
  // Compare the raw provider output before finalization as well: a provider
  // can echo the masked source while changing `ZQX0XQZ` into a mangled form
  // such as `ZQ ①000%`. The finalizer scrubs that debris and re-appends the
  // target-locale gender form, which would otherwise make a source echo look
  // like a translation and let the source text through this writer.
  const sourceCopy = normalizedSourceTexts.some((source) => isProtectedSourceCopy(source, raw))
    || (field === 'title'
      ? normalizedSourceTexts.some((source) => isTitleSourceCopy(incoming, source))
      : normalizedSourceTexts.some((source) => isDescriptionSourceCopy(incoming, source)));
  if (sourceCopy) {
    return { ...base, incoming, decision: 'skip:source-copy' };
  }

  if (field === 'description' && normalizedSourceTexts.some((source) => isStructureFlattenedCopy(source, incoming))) {
    return { ...base, incoming, decision: 'skip:structure-flattened' };
  }

  // LANGUAGE REFRESH (lib/translation-language-refresh.mjs): a published body,
  // long enough and not a copy, written in another language. It goes only when
  // the candidate reads as the target language and would not be queued again.
  if (languageRefresh) {
    const found = functionWordLanguage(existing);
    if (!found || found === locale) return { ...base, incoming, decision: 'skip:existing-good' };
    const defect = languageRefreshDefect({ job, locale, incoming, sourceText: normalizedSourceText });
    return defect
      ? { ...base, incoming, decision: 'skip:candidate-incomplete', reason: defect, languageDriven: true }
      : { ...base, incoming, decision: 'write', reason: 'function-words', languageDriven: true };
  }

  // Don't overwrite an already-good translation (one that isn't a source copy
  // and meets the min length). Only fill genuinely-missing/bad slots.
  if (existing && !existingSlotIsBad({
    field,
    existing,
    normalizedSourceText,
    normalizedSourceTexts,
  })) {
    // LANGUAGE ARM (workspace issue 16). Length and byte-exact copy are not the
    // only ways an existing value can be bad: it can be the wrong LANGUAGE.
    // missingSlots() one screen up already knows that — it queues a title when
    // titleLooksUntranslated() says the slot is still in the source language —
    // and this guard used to not ask. So a German title in the IT slot was long
    // enough and not byte-identical to the source: the queue asked for a
    // repair, and the repair was thrown away unread, every run, forever.
    // Measured on origin/main: this guard blocks 18'606 title slots (54,3% of
    // all queued title slots) and 100% of them were queued by the language
    // detector — 303/303 in the sampled audit, and by construction over the
    // whole corpus. The two predicates did not disagree occasionally; they
    // disagreed on the entire blocked set.
    //
    // The CANDIDATE side is not optional. fix-untranslated-titles.mjs:78
    // objects that widening the verdict "would hand the same input to the same
    // cascade and overwrite a half-good title with, at best, the same half-good
    // title" — and it is right about any guard that re-enables the write by
    // looking only at `existing`. So the arm asks the SAME question of the
    // candidate with the SAME predicate: 49,6% of candidates fail it (binnen-i,
    // compound residue, source function words) and stay rejected. Of the ones
    // that pass, an A/B judgement against the stored text scored 83,1% an
    // improvement and 12,3% a regression, ~7:1.
    //
    // Measured and deliberately NOT added, both net-negative on the same judged
    // sample: a detectJobTitleLocaleDetails() check on the candidate (net +102
    // vs +109) and a minimum length ratio against the existing text (+109, a
    // wash). The minimum guard is also the best-measured one.
    //
    // Descriptions: missingSlots() queues them on the completeness verdict, so
    // this guard asks the same verdict of the stored text and of the candidate.
    // A defective stored text is replaced only by a candidate that has no
    // defect left: one that would be flagged again is not written, and the
    // negative cache keeps it from being translated on every pass.
    if (field === 'description' && existing !== incoming && descriptionSlotDefect(job, locale)) {
      const candidateDefect = descriptionSlotDefect({
        ...job,
        descriptionByLocale: { ...job.descriptionByLocale, [locale]: incoming },
      }, locale);
      return candidateDefect
        ? { ...base, incoming, decision: 'skip:candidate-incomplete', reason: candidateDefect }
        : { ...base, incoming, decision: 'write' };
    }
    if (!langAware || field !== 'title') {
      return {
        ...base,
        incoming,
        decision: existing === incoming ? 'skip:no-op' : 'skip:existing-good',
      };
    }
    const ask = (title) => titleLooksUntranslatedForRepair({
      englishTitle: job.titleByLocale?.en,
      title,
      sourceTitle: normalizedSourceText,
      sourceLang: srcLang,
      targetLocale: locale,
      company: job.company || '',
      location: job.addressLocality || job.location || '',
    });
    const existingVerdict = ask(existing);
    if (!existingVerdict.untranslated) {
      return {
        ...base,
        incoming,
        decision: existing === incoming ? 'skip:no-op' : 'skip:existing-good',
      };
    }
    const candidateVerdict = ask(incoming);
    if (candidateVerdict.untranslated) {
      return {
        ...base,
        incoming,
        decision: 'skip:candidate-untranslated',
        reason: candidateVerdict.reason,
        existingDetectorReason: existingVerdict.reason,
        candidateDetectorReason: candidateVerdict.reason,
        languageDriven: true,
      };
    }
    return {
      ...base,
      incoming,
      decision: 'write',
      reason: existingVerdict.reason,
      existingDetectorReason: existingVerdict.reason,
      candidateDetectorReason: candidateVerdict.reason,
      languageDriven: true,
    };
  }

  return { ...base, incoming, decision: 'write' };
}

/**
 * Fold a semantic verdict into a structural result (#9675). Only a structural
 * `write` is affected; every other decision is returned unchanged. The verdict
 * is interpreted by the judge module, so there is one definition of "accept":
 * a missing verdict, a thrown judge or a non-finite score is
 * `skip:semantic-unavailable`, and the stored value stays.
 */
function applySemanticVerdict(structural, verdict) {
  if (structural?.decision !== 'write') return structural;
  const { outcome, score } = interpretSemanticVerdict(verdict);
  const semantic = {
    semanticScore: score,
    semanticReason: String(verdict?.reason || 'semantic-unavailable'),
  };
  if (outcome === SEMANTIC_VERDICT.ACCEPT) return { ...structural, ...semantic };
  const mismatch = outcome === SEMANTIC_VERDICT.MISMATCH;
  return {
    ...structural,
    ...semantic,
    decision: mismatch ? 'skip:semantic-mismatch' : 'skip:semantic-unavailable',
  };
}

/**
 * Overwrite policy (#9676). A structural `write` that REPLACES a stored value
 * (the language-driven arm) must also pass scripts/lib/local-mt-semantic-policy
 * .mjs: deterministic meaning guards, the echo ceiling and the calibrated
 * cutoff. `reject` and `unclear` keep the stored value. With a run guard, the
 * first unavailable verdict or a rejected share above the rollback limit
 * switches the arm off before the next candidate is written. Fills of an empty
 * slot are left to the judge's bootstrap gate.
 */
function applyOverwritePolicy(structural, judged, { sourceLang, locale, rollbackGuard } = {}) {
  if (structural?.decision !== 'write' || !structural.languageDriven) return judged;
  if (rollbackGuard?.status().tripped) {
    rollbackGuard.withhold();
    return {
      ...judged,
      decision: 'skip:semantic-rollback',
      semanticPolicy: { verdict: 'rollback', reason: rollbackGuard.status().reason },
    };
  }
  if (judged?.decision === 'skip:semantic-unavailable') {
    rollbackGuard?.observe({ verdict: POLICY_VERDICT.UNAVAILABLE, reason: judged.semanticReason });
    return judged;
  }
  if (judged?.decision === 'skip:semantic-mismatch') {
    rollbackGuard?.observe({ verdict: POLICY_VERDICT.REJECT, reason: 'semantic-mismatch' });
    return judged;
  }
  if (judged?.decision !== 'write') return judged;
  const policy = evaluateOverwritePolicy({
    sourceText: judged.normalizedSourceText,
    sourceLang,
    candidateText: judged.incoming,
    targetLocale: locale,
    existingText: judged.existing,
    score: judged.semanticScore,
  });
  rollbackGuard?.observe(policy);
  if (policy.shouldWrite) return { ...judged, semanticPolicy: policy };
  return {
    ...judged,
    semanticPolicy: policy,
    decision: policy.verdict === POLICY_VERDICT.UNCLEAR
      ? 'skip:semantic-unclear'
      : policy.verdict === POLICY_VERDICT.REJECT ? 'skip:semantic-reject' : 'skip:semantic-unavailable',
  };
}

/**
 * The full write guard: the structural chain plus the semantic gate.
 *
 * Synchronous by design, so it can be called from audits and one-liners: the
 * semantic score is passed in as `semanticVerdict` (already computed by
 * judgeMopupWrite() or by a test). Without it a structural `write` becomes
 * `skip:semantic-unavailable` — fail-closed: no score, no write.
 */
export function classifyMopupWrite({ semanticVerdict, ...options }) {
  const structural = classifyMopupStructure(options);
  return applyOverwritePolicy(structural, applySemanticVerdict(structural, semanticVerdict), {
    sourceLang: mopupSourceLang(options.job, options.field),
    locale: options.locale,
  });
}

/**
 * Run the semantic judge on a structural result and fold its verdict in.
 * The judge compares the normalized source with the FINALIZED candidate (the
 * exact text that would be written). It is only called for a structural
 * `write`, so rejected slots cost no embedding. A judge that throws is
 * treated as unavailable: the slot keeps its stored value.
 */
export async function judgeMopupWrite(structural, {
  sourceLang,
  locale,
  field,
  judge = judgeLocalMtMeaning,
  rollbackGuard,
} = {}) {
  if (structural?.decision !== 'write') return structural;
  let verdict;
  try {
    verdict = await judge({
      sourceText: structural.normalizedSourceText,
      candidateText: structural.incoming,
      sourceLang,
      targetLang: locale,
      field,
    });
  } catch {
    verdict = { accepted: false, score: null, reason: 'judge-error' };
  }
  return applyOverwritePolicy(structural, applySemanticVerdict(structural, verdict), {
    sourceLang,
    locale,
    rollbackGuard,
  });
}

/**
 * The only place the mop-up mutates a translated field. Judges a structural
 * `write` candidate and assigns it to `job[titleByLocale|descriptionByLocale]`
 * only on an accepted verdict; any other outcome — mismatch, missing score,
 * judge error — leaves the job object exactly as it was.
 *
 * With a `rollout` (scripts/lib/local-mt-semantic-rollout.mjs, #9677) the
 * boundary is also bounded: a language-driven overwrite needs the kill-switch
 * on and room under the per-phase cap. A withheld candidate returns
 * `withheld:<reason>` and the job is untouched. The run rollback stays the
 * #9676 guard (`rollbackGuard`, defaulting to the rollout's): the rollout only
 * counts its `skip:semantic-rollback` outcomes. Without a rollout the
 * behaviour is the #9675 gate plus the #9676 policy.
 */
export async function commitMopupCandidate({
  job,
  locale,
  field,
  candidate,
  judge = judgeLocalMtMeaning,
  rollout = null,
  rollbackGuard = rollout?.rollbackGuard,
}) {
  const kind = semanticWriteKind(candidate);
  if (rollout && candidate?.decision === 'write') {
    const reason = rollout.beforeJudge({ kind });
    if (reason) return { written: false, decision: `withheld:${reason}`, judged: candidate };
  }
  const judged = await judgeMopupWrite(candidate, {
    sourceLang: mopupSourceLang(job, field),
    locale,
    field,
    judge,
    rollbackGuard,
  });
  if (rollout) rollout.recordJudged(judged);
  if (judged?.decision !== 'write') {
    return { written: false, decision: judged?.decision, judged };
  }
  if (rollout) {
    const reason = rollout.admitWrite({ kind });
    if (reason) return { written: false, decision: `withheld:${reason}`, judged };
  }
  const bag = field === 'title' ? 'titleByLocale' : 'descriptionByLocale';
  if (!job[bag] || typeof job[bag] !== 'object') job[bag] = {};
  job[bag][locale] = judged.incoming;
  return { written: true, decision: judged.decision, judged };
}

/**
 * The kill-switch side of the write boundary (#9677). With
 * LOCAL_MT_LANG_AWARE_OVERWRITE off, a language-driven overwrite never
 * reaches commitMopupCandidate(): the mop-up loop drops it first. This counts
 * it in the rollout as `withheld:kill-switch` (the same decision the boundary
 * would take), so the telemetry says how many overwrites the switch held
 * back, and judges a sample bounded by the overwrite cap. The shadow verdicts
 * go through the #9675 gate and the #9676 policy but not through the run
 * rollback guard, and are counted apart from the enforced verdicts. Takes no
 * job: it cannot write. Returns null for anything that is not a withheld
 * overwrite.
 */
export async function shadowWithheldOverwrite({
  candidate,
  rollout,
  sourceLang,
  locale,
  field,
  judge = judgeLocalMtMeaning,
}) {
  if (!rollout || rollout.overwritesEnabled) return null;
  if (candidate?.decision !== 'write' || candidate.languageDriven !== true) return null;
  const decision = `withheld:${rollout.beforeJudge({ kind: 'overwrite' })}`;
  if (!rollout.shouldShadowJudge()) return { decision, shadowBucket: null, judged: null };
  const shadow = await judgeMopupWrite(candidate, { sourceLang, locale, field, judge });
  const shadowBucket = semanticBucketOf(shadow);
  rollout.recordShadowVerdict(shadowBucket);
  return { decision, shadowBucket, judged: shadow };
}

/**
 * Apply the rollout switch only to the language-aware repair arm. A normal
 * fill of a missing slot is always eligible; an existing non-empty title is
 * eligible only when classifyMopupStructure() has proved both that the stored
 * value is in the wrong language and that the candidate is not. This keeps
 * the flag from becoming a blanket overwrite switch (#1235).
 */
export function shouldApplyMopupWrite({
  decision,
  languageDriven = false,
  langAwareOverwrite = false,
}) {
  if (decision !== 'write') return false;
  return !languageDriven || langAwareOverwrite;
}

/**
 * Re-run only the two rejection classes that Opus-MT can rescue. The caller
 * supplies the already-masked request and the same job snapshot that reached
 * the Argos guard, so the rescue uses the existing finalizer and classifier
 * without a second write policy.
 *
 * `budgetOk` is checked before every local-model call. Once the elapsed-aware
 * budget is exhausted, the unattempted eligible slots are returned as deferred
 * so the next mop-up invocation can retry them.
 */
export async function rescueMopupRejects({
  targets,
  results,
  enabled = OPUS_MT_RESCUE,
  budgetOk = () => true,
  translate = translateWithLocalOpusMt,
  langAwareOverwrite = LANG_AWARE_OVERWRITE,
}) {
  const decisionTally = Object.fromEntries(WRITE_GUARD_DECISIONS.map((decision) => [decision, 0]));
  const eligible = [];

  for (const [id, rawText] of results) {
    const target = targets.get(id);
    if (!target) continue;
    const argos = classifyMopupStructure({
      job: target.job,
      locale: target.locale,
      field: target.field,
      rawText,
      protectedTokens: target.protectedTokens,
    });
    if (OPUS_MT_RESCUE_DECISIONS.has(argos.decision)) eligible.push({ id, target });
  }

  const writes = new Map();
  if (!enabled) {
    return { writes, decisionTally, attempted: 0, recovered: 0, deferred: 0 };
  }

  let attempted = 0;
  let recovered = 0;
  let deferred = 0;
  for (let index = 0; index < eligible.length; index++) {
    if (!budgetOk()) {
      deferred = eligible.length - index;
      break;
    }

    const { id, target } = eligible[index];
    const { request } = target;
    const rawText = await translate(request.text, request.from, request.to);
    const opus = classifyMopupStructure({
      job: target.job,
      locale: target.locale,
      field: target.field,
      rawText,
      protectedTokens: target.protectedTokens,
      languageRefresh: target.languageRefresh === true,
    });
    decisionTally[opus.decision] = (decisionTally[opus.decision] || 0) + 1;
    attempted++;

    // The rescue flag controls only this second model pass. The language-aware
    // write policy remains independently controlled by
    // LOCAL_MT_LANG_AWARE_OVERWRITE; a language-driven rescue write is eligible
    // only when that switch is on and both classifiers accept the candidate.
    if (shouldApplyMopupWrite({
      decision: opus.decision,
      languageDriven: opus.languageDriven,
      langAwareOverwrite,
    })) {
      writes.set(id, { rawText });
      recovered++;
    }
  }

  return { writes, decisionTally, attempted, recovered, deferred };
}

function logOpusMtRescueReport({ attempted, recovered, deferred, decisionTally }) {
  const total = attempted;
  console.log(`\n🚦 [local-mt] OpusMT rescue Write-guard decisions (${total} slots reached the chain):`);
  for (const decision of WRITE_GUARD_DECISIONS) {
    const n = decisionTally[decision] || 0;
    const pct = total ? ((100 * n) / total).toFixed(1) : '0.0';
    console.log(`   ${decision.padEnd(28)} ${String(n).padStart(6)}  ${pct}%`);
  }
  console.log(`   recovered slots${String(recovered).padStart(19)}  ${total ? ((100 * recovered) / total).toFixed(1) : '0.0'}%`);
  if (deferred > 0) {
    console.log(`   ⏰ ${deferred} eligible slots deferred to the next run because the elapsed-aware budget was exhausted.`);
  }
}

function normalizeCompanyKey(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Emit the semantic rollout telemetry (#9677): the console block and the
 * greppable JSON line always, the JSON file when the workflow names one
 * (uploaded as an artifact), a short job-summary block when running in
 * Actions. Written on every exit path of the mop-up, early returns included,
 * so a missing file means the step never ran, not that it ran clean.
 */
function reportSemanticTelemetry(snapshot, env = process.env) {
  console.log('');
  for (const line of formatSemanticTelemetry(snapshot)) console.log(line);
  const target = String(env.LOCAL_MT_SEMANTIC_TELEMETRY_PATH || '').trim();
  if (target) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf-8');
    } catch (err) {
      console.log(`::warning::[local-mt] could not write semantic telemetry to ${target}: ${err?.message || err}`);
    }
  }
  const summary = String(env.GITHUB_STEP_SUMMARY || '').trim();
  if (summary) {
    const { verdicts, written, withheld, cap } = snapshot;
    const lines = [
      `### Argos semantic gate (${snapshot.status})`,
      `- verdicts: accepted ${verdicts.accepted}, rejected ${verdicts.rejected}, unclear ${verdicts.unclear}, error ${verdicts.error}`,
      `- written: fill ${written.fill}, repair ${written.repair}, overwrite ${written.overwrite}/${cap.maxOverwrites}`,
      `- withheld: kill-switch ${withheld['kill-switch']}, cap ${withheld.cap}, rollback ${withheld.rollback}`,
    ];
    if (snapshot.rollbackRecommended) {
      lines.push(`- rollback recommended: set ${snapshot.killSwitch.variable}=0`);
    }
    try {
      fs.appendFileSync(summary, `${lines.join('\n')}\n\n`, 'utf-8');
    } catch { /* the summary is a convenience; the log line is the record */ }
  }
}

function semanticCandidateArtifactEntry({ job, locale, field, candidate, judged, mode, written }) {
  const verdict = semanticBucketOf(judged);
  // A cap/rollback/kill-switch decision may carry the structural candidate
  // through the commit result without ever calling the semantic judge. It is
  // withheld telemetry, not an accepted verdict; only folded judge results
  // have semanticReason (including errors with a null score).
  if (
    !verdict
    || typeof judged?.semanticReason !== 'string'
    || semanticWriteKind(candidate) !== 'overwrite'
  ) return null;
  const score = Number.isFinite(judged?.semanticScore) ? judged.semanticScore : null;
  const policy = judged?.semanticPolicy || null;
  return {
    jobKey: job?.url || job?.id || job?.slug || null,
    sourceLang: mopupSourceLang(job, field),
    targetLang: String(locale || ''),
    field,
    detectorReason: candidate?.existingDetectorReason || candidate?.reason || null,
    existingDetectorReason: candidate?.existingDetectorReason || null,
    candidateDetectorReason: candidate?.candidateDetectorReason || null,
    existingTitle: String(candidate?.existing || ''),
    candidateTitle: String(candidate?.incoming || ''),
    score,
    verdict,
    decision: judged?.decision || null,
    policyVerdict: policy?.verdict || null,
    policyReason: policy?.reason || judged?.semanticReason || null,
    policyFindings: Array.isArray(policy?.findings) ? policy.findings.slice() : [],
    mode,
    written: Boolean(written),
  };
}

/** Write the bounded per-candidate sample next to the aggregate telemetry. */
function reportSemanticCandidates(snapshot, env = process.env) {
  const target = String(env.LOCAL_MT_SEMANTIC_CANDIDATES_PATH || '').trim();
  if (!target) return;
  try {
    writeJson(target, snapshot);
  } catch (err) {
    console.log(`::warning::[local-mt] could not write semantic candidate sample to ${target}: ${err?.message || err}`);
  }
}

async function main() {
  // Parse CLI options only for direct execution. This module is imported by
  // mark-mistranslated-jobs.mjs; its flags must not configure an imported
  // mop-up phase, even when both entry points receive --dry-run.
  const dryRun = parseFlag('--dry-run') || String(process.env.LOCAL_MT_DRY_RUN || '0') === '1';
  const maxJobs = Number(parseOpt('--max-jobs', process.env.LOCAL_MT_MAX_JOBS)) || 2000;

  // One rollback guard per run for the overwrite arm (#9676), shared with the
  // rollout so the telemetry reports the same guard the write boundary obeys.
  const rollout = createSemanticRolloutFromEnv(process.env, {
    overwritesEnabled: LANG_AWARE_OVERWRITE,
    rollbackGuard: createSemanticRollbackGuard(),
  });
  const candidateRecorder = createSemanticCandidateRecorder();
  // Publish the run start (WRITE-ONCE) so that under the Argos-first ordering this
  // BULK pass (Phase 2a) — which runs BEFORE the cascade — establishes the shared
  // run clock. The cascade (Phase 2b) and the leftover mop-up (Phase 2c) then bound
  // their elapsed-aware deadlines to the TRUE whole-job start, keeping the total
  // under the 350min timeout. No-op when a marker already exists (cascade-first, or
  // this being the Phase 2c pass after the cascade seeded it). Uses this process's
  // start (RUN_START_MS falls back locally when no marker exists yet).
  markRunStart(RUN_START_MS);

  try {
    await runMopup({ dryRun, maxJobs, rollout, candidateRecorder });
    // Every early return of the pass (nothing queued, dry run, budget exhausted)
    // still owes the CI guard its line: a missing proof is a red run.
    if (!outcomeAttempted) recordOutcome({ requests: 0, ok: 0, failed: 0, reason: dryRun ? 'dry-run' : 'no-batch' });
    // The closing line comes LAST, after every slice write: without it the checker
    // rejects the pass, so a crash whose own row could not be appended still fails.
    // A failed append of the worker verdict leaves the pass unproven for the same reason.
    if (outcomeLost) {
      // Fail closed: best-effort `crashed` row (explicit reason in the verdict), no `done`
      // line (the checker rejects the pass anyway) and a non-zero exit code of the step.
      console.log('::error title=Argos outcome::the outcome ledger could not be written: the pass stays unproven');
      recordLocalMtOutcome({ requests: 0, ok: 0, failed: 0, reason: 'crashed' });
      process.exitCode = 1;
    } else recordLocalMtDone();
  } catch (err) {
    // Also record the crash when the worker line is already in the ledger: a pass
    // whose translations were produced but never persisted must not leave a
    // passing row as the only proof (and without `done` it is rejected anyway).
    recordOutcome({ requests: 0, ok: 0, failed: 0, reason: 'crashed' });
    throw err;
  } finally {
    reportSemanticTelemetry(rollout.snapshot());
    reportSemanticCandidates(candidateRecorder.snapshot());
  }
}

export function writeMopupSlice(filePath, data) {
  writeJson(filePath, data);
}

export async function runMopup({
  dryRun,
  maxJobs,
  rollout,
  candidateRecorder = null,
  sliceDir = BY_CRAWLER_DIR,
  cachePath = NEGATIVE_CACHE_PATH,
}) {
  // Elapsed-aware early-out (#2212): if the cascade already consumed the run-wide
  // window, there is no time to safely run a Python batch (spawn timeout =
  // TIME_BUDGET_MS - WRITE_RESERVE_MS would be non-positive, which spawnSync
  // treats as "no timeout" = unbounded). Step aside so the always()-guarded commit
  // step runs well before the 350min job timeout instead of risking a kill.
  if (TIME_BUDGET_MS <= WRITE_RESERVE_MS) {
    const elapsedMin = Math.round((Date.now() - RUN_START_MS) / 60000);
    console.log(`⏰ [local-mt] Run-wide budget effectively exhausted (${Math.round(TIME_BUDGET_MS / 1000)}s left of the ${Math.round(MOPUP_DEADLINE_MS / 60000)}min deadline, ~${elapsedMin}min elapsed) — skipping mop-up so the commit step runs before the job timeout. Leftovers stay flagged for the next run.`);
    return;
  }

  console.log('🔍 [local-mt] Scanning per-crawler slices for translation gaps...\n');

  if (!fs.existsSync(sliceDir)) {
    console.log('ℹ️  by-crawler dir not found — nothing to do.');
    return;
  }

  const sliceFiles = listSliceFileNames(sliceDir);
  const negativeCache = readNegativeCache(cachePath);
  const negativeCacheNow = Date.now();
  let negativeCacheHits = 0;
  let negativeCacheChanged = false;

  // Build the FULL candidate list first — no early exit on maxJobs here. The
  // old code capped mid-scan while walking sliceFiles alphabetically, so any
  // slice sorted after wherever the cap landed (e.g. postfinance.json,
  // richemont.json — both past position ~200/570) never got scanned, on any
  // run, ever: a permanent starvation the falling headline count could not
  // reveal (issue #6109 — same shape job-traffic-priority.mjs's header
  // describes for the cascade). Ordering the full candidate set below by the
  // same traffic-priority the cascade already uses fixes it for this free
  // tier too, at the cost of reading every slice instead of stopping early.
  const candidates = []; // { file, jobIdx, job, slots }
  let scannedJobs = 0;
  let unsupportedSourceFallbacks = 0;
  const refreshCandidates = []; // published bodies in the wrong language
  const cohort = trackLanguageRefreshCohort(negativeCache.refreshCohort);
  let unreadSlices = 0;
  // Misura la copertura della coorte <24h nella scansione che stiamo gia'
  // facendo — la corsia freschezza ordina `candidates`, non la coda pending
  // (issue #7362). Stesso `now` per tutta la passata, cosi' la finestra non
  // scivola sotto i contatori mentre la scansione dura.
  const freshMeter = createFreshCoverageMeter({ now: Date.now() });

  for (const file of sliceFiles) {
    const filePath = path.join(sliceDir, file);
    const data = readJson(filePath);
    if (!data || !Array.isArray(data.jobs)) {
      unreadSlices += 1;
      continue;
    }

    // Argos has no Romansh model and the Codex title lane historically only
    // admitted non-empty slots. Apply only the reviewed source-title mappings
    // before queueing, so a source-only unsupported-language record is repaired
    // by this lane instead of sending impossible `rm -> locale` requests.
    let fallbackChanged = false;
    if (!dryRun) {
      for (const job of data.jobs) {
        const repaired = fillUnsupportedSourceTitleSlots(job, LOCALES);
        if (!repaired.changed) continue;
        fallbackChanged = true;
        unsupportedSourceFallbacks += repaired.filled;
      }
      if (fallbackChanged) writeMopupSlice(filePath, data);
    }

    for (let jobIdx = 0; jobIdx < data.jobs.length; jobIdx++) {
      scannedJobs++;
      const job = data.jobs[jobIdx];
      cohort.observe(job);
      const refresh = languageRefreshSlots(job);
      if (refresh.length > 0) refreshCandidates.push({ file, jobIdx, job, slots: refresh });
      if (!needsWork(job)) {
        freshMeter.observe(job, { inScope: false });
        continue;
      }

      const slots = missingSlots(job);
      freshMeter.observe(job, { inScope: true, slotCount: slots.length });
      if (slots.length === 0) continue;

      const queueableSlots = queueableMopupSlots(job, slots, negativeCache, negativeCacheNow);
      if (queueableSlots.length === 0) continue;
      const sourceCopyDescription = queueableSlots.some((slot) => isSourceCopyDescriptionSlot(job, slot));
      candidates.push({ file, jobIdx, job, slots, sourceCopyDescription });
    }
  }

  let popularity = readJson(path.join(ROOT, TRAFFIC_SOURCE_PATH));
  if (!popularity || typeof popularity !== 'object' || Array.isArray(popularity)) {
    console.warn(`⚠️  [local-mt] ${TRAFFIC_SOURCE_PATH} missing/unreadable — ordering this pass oldest-first instead (still fair, just not traffic-weighted).`);
    popularity = {};
  }
  const sourceCopyCandidateCount = candidates.filter((candidate) => candidate.sourceCopyDescription).length;
  const sourceCopyJobs = new WeakSet(
    candidates.filter((candidate) => candidate.sourceCopyDescription).map((candidate) => candidate.job),
  );
  const { selected: selectedJobs, stats } = orderMopupJobsByTraffic(
    candidates.map((c) => c.job),
    popularity,
    maxJobs,
    { priorityOf: (job) => sourceCopyJobs.has(job) },
  );
  for (const line of formatPriorityReport(stats, { freshCoverage: freshMeter.stats() })) console.log(line);
  const selectedSourceCopyJobs = selectedJobs.filter((job) => sourceCopyJobs.has(job)).length;
  console.log(`   Source-copy description lane: ${selectedSourceCopyJobs}/${sourceCopyCandidateCount} candidate job(s) selected; stale members run before the freshness head, fresh members remain in it.`);

  const byJob = new Map(candidates.map((c) => [c.job, c]));
  const selected = selectedJobs.map((job) => byJob.get(job)).filter(Boolean);

  // Build the batch: a flat list of translation requests + back-references so we
  // can write each result into the right { file, jobIndex, locale, field }.
  const requests = [];   // { id, text, from, to }
  const targets = new Map(); // id -> { file, jobIdx, locale, field }
  const jobsInScope = []; // { file, jobIdx } (deduped)
  const jobSeen = new Set();
  let nextId = 0;
  // Overwrite slots are queued only up to what this pass can write (see
  // overwriteQueueBudget); the rest stay for a run whose rollout has room.
  const earlierRollback = readOverwriteRollback(RUN_START_MS);
  const overwriteBudget = overwriteQueueBudget({
    overwritesEnabled: rollout.overwritesEnabled,
    maxOverwrites: rollout.snapshot().cap.maxOverwrites,
    rollbackTripped: Boolean(earlierRollback),
    factor: process.env.LOCAL_MT_OVERWRITE_QUEUE_FACTOR ?? 4,
  });
  let overwriteQueued = 0;
  let overwriteDeferred = 0;
  let overwriteTitleHandoff = 0;

  for (const { file, jobIdx, job, slots } of selected) {
    const titleSrcLang = mopupSourceLang(job, 'title');
    const descriptionSrcLang = mopupSourceLang(job, 'description');
    const tbl = job.titleByLocale || {};
    const dbl = job.descriptionByLocale || {};
    const sourceTitle = mopupSourceText(job, 'title', MIN_TITLE_CHARS);
    const sourceDesc = mopupSourceText(job, 'description', MIN_DESC_CHARS);

    let queued = 0;
    for (const { locale, field } of slots) {
      const srcLang = field === 'title' ? titleSrcLang : descriptionSrcLang;
      const text = field === 'title' ? sourceTitle : sourceDesc;
      if (!text) continue;
      const normalizedText = prepareArgosRequestText(text, srcLang, field);
      const existing = field === 'title'
        ? String(tbl[locale] || '').trim()
        : String(dbl[locale] || '').trim();
      const negativeCacheKey = negativeMopupCacheKey({
        text: normalizedText,
        from: srcLang,
        to: locale,
        field,
        existing,
      });
      if (negativeCacheBlocksMopupSlot(
        negativeCache,
        negativeCacheKey,
        { job, locale, field },
        negativeCacheNow,
      )) {
        negativeCacheHits++;
        continue;
      }
      const sourceCopyDescription = isSourceCopyDescriptionSlot(job, { locale, field });
      const overwrite = isOverwriteSlot(job, { locale, field });
      if (!shouldQueueArgosSlot(job, { locale, field })) {
        overwriteTitleHandoff++;
        continue;
      }
      if (overwrite) {
        if (overwriteQueued >= overwriteBudget) {
          overwriteDeferred++;
          continue;
        }
        overwriteQueued++;
      }
      const id = `r${nextId++}`;
      // Mask gender trigraphs so Argos never sees the raw code (see
      // buildMopupRequest). The sentinels are carried on the target entry and
      // restored — in the target locale's display form — by the write loop.
      const { request, protectedTokens } = buildMopupRequest({ id, text, from: srcLang, to: locale, field });
      requests.push(request);
      targets.set(id, {
        file,
        jobIdx,
        job,
        locale,
        field,
        request,
        protectedTokens,
        negativeCacheKey,
        overwrite,
        sourceCopyDescription,
      });
      queued++;
    }
    if (queued > 0) {
      const key = `${file}#${jobIdx}`;
      if (!jobSeen.has(key)) { jobSeen.add(key); jobsInScope.push({ file, jobIdx }); }
    }
  }

  // Published bodies in the wrong language: after every new or incomplete ad,
  // on their own small budget. Each write replaces a served text, so they
  // follow the overwrite switch, the run rollback and the semantic cap.
  if (!dryRun && unreadSlices === 0) {
    cohort.start(refreshCandidates, new Date(negativeCacheNow).toISOString(), process.env.GITHUB_RUN_ID);
  }
  function checkpointRefreshCohort(phase) {
    if (dryRun || !cohort.state) return;
    negativeCache.refreshCohort = cohort.state;
    if (cohort.consumeChanges()) writeJson(cachePath, negativeCache);
    console.log(`[language-refresh-cohort] ${JSON.stringify({
      phase, ...cohort.report(unreadSlices === 0),
    })}`);
  }
  checkpointRefreshCohort('scan');
  const refresh = queueLanguageRefresh({
    candidates: refreshCandidates,
    popularity,
    maxSlots: rollout.overwritesEnabled && !earlierRollback ? LANGUAGE_REFRESH_MAX_SLOTS : 0,
    targets,
    negativeCache,
    now: negativeCacheNow,
    nextId,
    allSlicesSeen: unreadSlices === 0,
  });
  requests.push(...refresh.requests);
  // Pruning is independent of the worker. Save it even when nothing is
  // queued or the worker exits before producing a successful translation.
  if (!dryRun && refresh.pruned > 0) writeJson(cachePath, negativeCache);
  for (const { file, jobIdx } of refresh.jobs) {
    const key = `${file}#${jobIdx}`;
    if (!jobSeen.has(key)) { jobSeen.add(key); jobsInScope.push({ file, jobIdx }); }
  }
  console.log(`   🌐 Language refresh: ${refreshCandidates.length} job(s) with a body in the wrong language · ${refresh.requests.length} slot(s) queued last, ${refresh.deferred} for a later pass, ${refresh.waiting} waiting for a retry, ${refresh.exhausted} given up after repeated failures.`);

  console.log(`📊 [local-mt] Scanned ${scannedJobs} jobs across ${sliceFiles.length} slices · ${candidates.length} candidates in the queue.`);
  if (unsupportedSourceFallbacks > 0) {
    console.log(`   🧩 ${unsupportedSourceFallbacks} unsupported-source title slot(s) repaired from reviewed mappings.`);
  }
  console.log(`   ${jobsInScope.length} jobs in scope · ${requests.length} field translations queued.\n`);
  if (negativeCacheHits > 0) {
    console.log(`   ♻️  ${negativeCacheHits} fields skipped by the negative MT cache (TTL ${Math.round(NEGATIVE_CACHE_TTL_MS / 86400000)}d).`);
  }
  console.log(`   Overwrite slots: ${overwriteQueued} queued, ${overwriteDeferred} deferred (budget ${overwriteBudget}${earlierRollback ? `; rollback already tripped this run: ${earlierRollback.reason}` : ''}${rollout.overwritesEnabled ? '' : '; kill-switch off, shadow sample only'}).`);
  if (overwriteTitleHandoff > 0) {
    console.log(`   ${overwriteTitleHandoff} title overwrite slot(s) reserved for the Codex title-repair lane.`);
  }

  if (requests.length === 0) {
    console.log(negativeCacheHits > 0
      ? '✅ [local-mt] No uncached mop-up requests remain — rejected fields stay deferred for the next cache expiry or source change.'
      : '✅ [local-mt] Nothing to mop up — all locale fields already complete.');
    return;
  }

  // Source-copy descriptions first, then titles, then the remaining descriptions
  // (see orderMopupRequestsTitleFirst): the worker is FIFO and a timeout kill
  // keeps only completed requests. Overwrite titles go after the fills and
  // repairs of empty or broken slots.
  // The language refresh was appended to `requests` after every other one and is
  // a plain description, so it stays at the end of the last group.
  const orderedRequests = orderMopupRequestsTitleFirst(
    requests,
    (r) => targets.get(r.id)?.field,
    (r) => targets.get(r.id)?.overwrite === true,
    (r) => targets.get(r.id)?.sourceCopyDescription === true,
  );
  const sourceCopyDescriptionRequestCount = orderedRequests.filter((r) => targets.get(r.id)?.sourceCopyDescription === true).length;
  const titleRequestCount = orderedRequests.filter((r) => targets.get(r.id)?.field === 'title').length;
  console.log(`   Order: ${sourceCopyDescriptionRequestCount} source-copy description request(s) first, then ${titleRequestCount} title request(s), then ${orderedRequests.length - sourceCopyDescriptionRequestCount - titleRequestCount} other description request(s).`);

  if (dryRun) {
    console.log('🏁 [local-mt] Dry run — not invoking Python, not writing slices.');
    const sample = orderedRequests.slice(0, 5)
      .map((r) => `   ${r.from}->${r.to} [${(r.text || '').slice(0, 50)}…]`)
      .join('\n');
    console.log('   Sample requests:\n' + sample);
    return;
  }

  // Run the Python worker ONCE over the whole batch (models loaded once).
  const jsonl = orderedRequests.map((r) => JSON.stringify(r)).join('\n') + '\n';
  console.log(`🐍 [local-mt] Invoking ${PYTHON} ${path.relative(ROOT, PY_SCRIPT)} on ${requests.length} requests...`);
  const started = Date.now();
  const proc = spawnSync(PYTHON, [PY_SCRIPT], {
    input: jsonl,
    encoding: 'utf-8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: TIME_BUDGET_MS - WRITE_RESERVE_MS,
  });

  const timedOut = proc.error?.code === 'ETIMEDOUT';
  // ENOBUFS: stdout exceeded maxBuffer — proc.stdout holds up to maxBuffer of
  // captured output; treat like ETIMEDOUT and fall through to parse the partial
  // JSONL rather than dropping all work for the run.
  const bufOverflow = proc.error?.code === 'ENOBUFS';
  if (proc.error && !timedOut && !bufOverflow) {
    console.error(`❌ [local-mt] Failed to spawn Python worker: ${proc.error.message}`);
    recordOutcome({ requests: requests.length, ok: 0, failed: requests.length, reason: 'spawn-error' });
    process.exitCode = 1;
    return;
  }
  if (timedOut) {
    // Process stalled: killed by the timeout guard. Fall through to parse
    // whatever partial stdout was captured before the kill so partial results
    // are committed rather than lost.
    console.warn(`⏰ [local-mt] Python worker killed after ${Math.round((TIME_BUDGET_MS - WRITE_RESERVE_MS) / 60000)}min timeout (${Math.round(TIME_BUDGET_MS / 60000)}min budget minus the ${Math.round(WRITE_RESERVE_MS / 60000)}min write reserve) — will commit partial results.`);
  } else if (bufOverflow) {
    console.warn(`⚠️  [local-mt] Python worker stdout exceeded 256 MB maxBuffer — parsing captured partial results. Consider reducing --max-jobs or LOCAL_MT_MAX_JOBS.`);
  } else if (proc.status !== 0) {
    console.error(`❌ [local-mt] Python worker exited with status ${proc.status}.`);
    recordOutcome({ requests: requests.length, ok: 0, failed: requests.length, reason: `worker-exit-${proc.status}` });
    process.exitCode = 1;
    return;
  }

  // Parse JSONL responses.
  const results = new Map(); // id -> translated text
  const answered = new Set();
  let okCount = 0;
  let errCount = 0;
  for (const line of (proc.stdout || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let res;
    try { res = JSON.parse(trimmed); } catch { continue; }
    if (res?.id) answered.add(res.id);
    if (res && res.id && typeof res.text === 'string' && res.text.trim()) {
      results.set(res.id, res.text);
      okCount++;
    } else {
      errCount++;
    }
  }
  console.log(`   ✅ ${okCount} translated · ${errCount} failed · ${Math.round((Date.now() - started) / 1000)}s\n`);
  // CI guard (scripts/ci/check-local-mt-outcome.mjs): with zero or mostly failed
  // translations this step still exits 0 and leaves the slices untouched, so the
  // run would stay green. Record the verdict inputs for the job's final step.
  recordOutcome({ requests: requests.length, ok: okCount, failed: errCount, reason: timedOut ? 'timeout' : 'completed' });

  for (const id of answered) {
    const target = targets.get(id);
    if (target?.languageRefresh) cohort.mark(target, 'attempted');
  }
  checkpointRefreshCohort('worker');

  // A refresh slot that failed on its own text costs it one of its attempts.
  // Output cut by the buffer limit says nothing about any single text.
  if (!bufOverflow) {
    for (const { id, reason } of refreshWorkerFailures({
      requests: orderedRequests,
      answered,
      translated: new Set(results.keys()),
      timedOut,
      isRefresh: (requestId) => targets.get(requestId)?.languageRefresh === true,
    })) {
      recordRefreshAttempt(negativeCache, targets.get(id).negativeCacheKey, reason);
      negativeCacheChanged = true;
    }
  }

  if (okCount === 0) {
    console.log('⚠️  [local-mt] Zero successful translations — leaving slices untouched.');
    return;
  }

  const budgetOk = () => (Date.now() - started) < TIME_BUDGET_MS;
  const rescueBudgetOk = () => (Date.now() - started) < Math.max(0, TIME_BUDGET_MS - WRITE_RESERVE_MS);
  const opusRescue = OPUS_MT_RESCUE
    ? await rescueMopupRejects({
        targets,
        results,
        budgetOk: rescueBudgetOk,
        langAwareOverwrite: LANG_AWARE_OVERWRITE,
      })
    : null;
  if (opusRescue) logOpusMtRescueReport(opusRescue);

  // Group results by file → apply, with the same write guards relocalize uses.
  const byFile = new Map(); // file -> array of { jobIdx, locale, field, text }
  for (const [id, text] of results) {
    const tgt = targets.get(id);
    if (!tgt) continue;
    if (!byFile.has(tgt.file)) byFile.set(tgt.file, []);
    byFile.get(tgt.file).push({ ...tgt, id, text });
  }

  let filesWritten = 0;
  let fieldsFilled = 0;
  let flagsCleared = 0;
  // Observability for the language arm. Every slot that reached the guard chain
  // is counted under the decision that disposed of it, and the language-driven
  // ones are counted per detector reason, so a run can be read off the log
  // without re-running the audit. This is what makes "observe one run first"
  // mean something: with the switch OFF the shadow counters say exactly how
  // many fields the flip would rewrite, on the real production queue.
  const decisionTally = {};
  const langWriteReasons = {};
  const langSkipReasons = {};
  let shadowWithheld = 0;
  let languageFieldsRewritten = 0;
  const semanticTally = {};
  // One rollback guard per run for the overwrite arm (#9676), created in main().
  const overwriteRollback = rollout.rollbackGuard;

  let filesVisited = 0;
  for (const [file, edits] of byFile) {
    if (!budgetOk()) {
      let unwritten = 0;
      let index = 0;
      for (const pending of byFile.values()) {
        if (index++ >= filesVisited) unwritten += pending.length;
      }
      console.log(`⏰ [local-mt] Time budget reached — stopping before the remaining ${byFile.size - filesVisited} of ${byFile.size} slice files: ${unwritten} translated field(s) left unwritten (their units stay in the unit cache for the next pass).`);
      break;
    }
    filesVisited += 1;
    const filePath = path.join(sliceDir, file);
    const data = readJson(filePath);
    if (!data || !Array.isArray(data.jobs)) continue;

    let fileChanged = false;
    const touchedJobs = new Set();
    const semanticCandidates = [];
    const acceptedRefresh = [];

    for (const { id, jobIdx, locale, field, text, protectedTokens, negativeCacheKey, languageRefresh, refreshSourceLang } of edits) {
      const stored = data.jobs[jobIdx];
      if (!stored) continue;
      // A refresh may translate from a language other than the declared one.
      // The copy shares the locale bags, so a write lands on the stored job.
      const job = languageRefresh ? { ...stored, sourceLang: refreshSourceLang } : stored;
      const srcLang = mopupSourceLang(job, field);
      if (locale === srcLang) continue; // never write the source locale

      const bag = field === 'title' ? 'titleByLocale' : 'descriptionByLocale';
      if (!job[bag] || typeof job[bag] !== 'object') job[bag] = {};

      // Quality parity with the other two entry points: the SAME shared exit
      // transform (`finalizeTranslatedText`, via finalizeMopupTranslation) —
      // balance markdown markers, restore the masked gender trigraphs in the
      // target locale's display form, apply the protected-term glossary, strip
      // leaked template placeholders. The raw Argos output skipped all of it, so
      // the BULK of the mop-up-translated corpus (the workhorse tier) shipped
      // lower quality than the cascade's — orphan `**` leaking as literal
      // markers, meaning-inverted MT (e.g. DE "Nachtwache" → IT "orologio
      // notturno") never corrected, a German "(m/w/d)" surviving verbatim into an
      // Italian title, and a leaked "(ORGANIZZAZIONE)" reaching the dataset.
      // Returns '' when nothing meaningful survives, which the guard chain skips.
      // The whole chain (empty-raw → finalize-empty → source-copy →
      // existing-good → language arm) lives in classifyMopupStructure() so the
      // reject audit can observe it; the semantic gate runs below, only on a
      // slot that would actually be written.
      const structural = classifyMopupStructure({
        job, locale, field, rawText: text, protectedTokens,
      });
      const { decision, reason, languageDriven } = structural;
      decisionTally[decision] = (decisionTally[decision] || 0) + 1;
      if (languageDriven) {
        const bucket = decision === 'write' ? langWriteReasons : langSkipReasons;
        bucket[reason] = (bucket[reason] || 0) + 1;
      }
      // Shadow arm: with the switch off, a language-driven write is counted and
      // withheld. The corpus is untouched and the log still reports the volume.
      // Missing fields remain eligible regardless of the rollout switch.
      const rescue = opusRescue?.writes.get(id);
      const finalCandidate = rescue
        ? classifyMopupStructure({
            job,
            locale,
            field,
            rawText: rescue.rawText,
            protectedTokens,
          })
        : structural;
      if (rescue && finalCandidate.decision === 'write') {
        if (negativeCache.entries[negativeCacheKey]) {
          delete negativeCache.entries[negativeCacheKey];
          negativeCacheChanged = true;
        }
      } else if (NEGATIVE_CACHE_DECISIONS.has(finalCandidate.decision)) {
        negativeCache.entries[negativeCacheKey] = negativeCacheEntry(
          negativeCacheKey,
          finalCandidate.decision,
        );
        negativeCacheChanged = true;
        if (languageRefresh && finalCandidate.decision !== 'skip:no-op') {
          recordRefreshAttempt(negativeCache, negativeCacheKey, finalCandidate.decision);
        }
      }
      if (!shouldApplyMopupWrite({
        decision: finalCandidate.decision,
        languageDriven: finalCandidate.languageDriven,
        langAwareOverwrite: LANG_AWARE_OVERWRITE,
      })) {
        if (decision === 'write' && languageDriven) {
          shadowWithheld++;
        }
        // Kill-switch telemetry and shadow sample (#9677). Never writes.
        const shadowOutcome = await shadowWithheldOverwrite({
          candidate: finalCandidate,
          rollout,
          sourceLang: srcLang,
          locale,
          field,
        });
        const shadowEntry = semanticCandidateArtifactEntry({
          job,
          locale,
          field,
          candidate: finalCandidate,
          judged: shadowOutcome?.judged,
          mode: 'shadow',
          written: false,
        });
        if (shadowEntry) candidateRecorder?.record(shadowEntry);
        continue;
      }

      const current = String(job[bag][locale] || '').trim();
      if (current === String(finalCandidate.incoming || '').trim()) {
        decisionTally['skip:no-op'] = (decisionTally['skip:no-op'] || 0) + 1;
        if (!negativeCache.entries[negativeCacheKey]) {
          negativeCache.entries[negativeCacheKey] = negativeCacheEntry(
            negativeCacheKey,
            'skip:no-op',
          );
          negativeCacheChanged = true;
        }
        continue;
      }

      // Semantic gate (#9675): the structural chain cannot tell
      // `Gefängnisseelsorger → Cappellano carcerario` from
      // `Gefängnisseelsorger → Prigionieri`. Keep candidates in the original
      // edit order, warm their exact finalized texts in batches, then consume
      // the verdicts sequentially below. The semantic policy and the rollout
      // rollback/cap therefore still observe the same order as before.
      //
      // Not negative-cached on purpose: the fill threshold is still a
      // bootstrap value and the overwrite cutoff rests on a small synthetic
      // dataset, so a cached verdict would park the slot for a week on a
      // provisional number.
      semanticCandidates.push({
        job, jobIdx, locale, field, candidate: finalCandidate, languageDriven,
        refreshKey: languageRefresh ? negativeCacheKey : null,
      });
    }

    for (const semanticBlock of semanticCandidateBlocks(semanticCandidates)) {
      const semanticTexts = [];
      for (const { candidate } of semanticBlock) {
        semanticTexts.push(candidate.normalizedSourceText, candidate.incoming);
      }
      try {
        const warmup = await prewarmLocalMtMeaning(semanticTexts, {
          batchSize: SEMANTIC_PREWARM_BATCH_SIZE,
        });
        if (warmup.failed > 0) {
          console.warn(`⚠️  [local-mt] Semantic embedding warm-up failed for ${warmup.failed} text(s); falling back to one-text judge calls.`);
        }
      } catch (error) {
        console.warn(`⚠️  [local-mt] Semantic embedding warm-up unavailable (${error?.message || 'unknown error'}); falling back to one-text judge calls.`);
      }

      for (const { job, jobIdx, locale, field, candidate, languageDriven, refreshKey } of semanticBlock) {
        const committed = await commitMopupCandidate({
          job,
          locale,
          field,
          candidate,
          rollout,
          rollbackGuard: overwriteRollback,
        });
        semanticTally[committed.decision] = (semanticTally[committed.decision] || 0) + 1;
        const candidateEntry = semanticCandidateArtifactEntry({
          job,
          locale,
          field,
          candidate,
          judged: committed.judged,
          mode: 'enforcing',
          written: committed.written,
        });
        if (candidateEntry) candidateRecorder?.record(candidateEntry);
        if (refreshKey && REFRESH_TEXT_REJECTIONS.has(committed.decision)) {
          recordRefreshAttempt(negativeCache, refreshKey, committed.decision);
          negativeCacheChanged = true;
        }
        if (!committed.written) continue;
        if (refreshKey) acceptedRefresh.push({ job, locale, field });
        if (refreshKey && clearRefreshAttempt(negativeCache, refreshKey)) negativeCacheChanged = true;

        fileChanged = true;
        fieldsFilled++;
        if (languageDriven) languageFieldsRewritten++;
        touchedJobs.add(jobIdx);
      }
    }

    // Clear needsRetranslation ONLY when the job is now actually complete.
    for (const jobIdx of touchedJobs) {
      const job = data.jobs[jobIdx];
      if (job && job.needsRetranslation) {
        const outcome = reconcileRetranslationState(job, { attempted: false });
        if (outcome === 'cleared') { flagsCleared++; fileChanged = true; }
      }
    }

    if (fileChanged) {
      // Use the shared slice boundary so localization updates cannot bypass
      // the previous-slug preservation guard.
      writeMopupSlice(filePath, data);
      for (const target of acceptedRefresh) cohort.mark(target, 'accepted');
      filesWritten++;
    }
  }

  if (!dryRun && negativeCacheChanged) writeJson(cachePath, negativeCache);
  checkpointRefreshCohort('writes');

  console.log(`\n📈 [local-mt] Mop-up results:`);
  console.log(`   ${fieldsFilled} locale fields filled across ${filesWritten} slice files`);
  console.log(`   ${flagsCleared} needsRetranslation flags cleared (now complete)`);

  // Guard-chain report. Printed unconditionally: the point of the switch is to
  // be able to read a run before flipping it, which needs the numbers to be
  // there when it is still off.
  const sorted = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]);
  const totalDecisions = Object.values(decisionTally).reduce((a, b) => a + b, 0);
  console.log(`\n🚦 [local-mt] Write-guard decisions (${totalDecisions} slots reached the chain):`);
  for (const [decision, n] of sorted(decisionTally)) {
    const pct = totalDecisions ? ((100 * n) / totalDecisions).toFixed(1) : '0.0';
    console.log(`   ${decision.padEnd(28)} ${String(n).padStart(6)}  ${pct}%`);
  }
  const semanticTotal = Object.values(semanticTally).reduce((a, b) => a + b, 0);
  console.log(`\n🧭 [local-mt] Semantic gate (${semanticTotal} candidates judged before write):`);
  for (const [decision, n] of sorted(semanticTally)) {
    const pct = semanticTotal ? ((100 * n) / semanticTotal).toFixed(1) : '0.0';
    console.log(`   ${decision.padEnd(28)} ${String(n).padStart(6)}  ${pct}%`);
  }
  const rollback = overwriteRollback.status();
  recordOverwriteRollback(RUN_START_MS, rollback);
  console.log(`   overwrite rollback: ${rollback.tripped ? 'TRIPPED' : 'armed'} (${rollback.reason}; observed=${rollback.observed} rejected=${rollback.regressions} unavailable=${rollback.unavailable} withheld=${rollback.withheld} limit=${rollback.maxRegressionRate})`);
  const langWrites = Object.values(langWriteReasons).reduce((a, b) => a + b, 0);
  const langSkips = Object.values(langSkipReasons).reduce((a, b) => a + b, 0);
  console.log(`\n🌍 [local-mt] Language arm — LOCAL_MT_LANG_AWARE_OVERWRITE=${LANG_AWARE_OVERWRITE ? '1 (ENFORCING, writes applied)' : '0 (SHADOW, writes withheld)'}`);
  console.log(`   ${langWrites} wrong-language slots with a target-language candidate${LANG_AWARE_OVERWRITE ? ` → ${languageFieldsRewritten} actually overwritten` : ` → WITHHELD (${shadowWithheld} not written)`}`);
  for (const [reason, n] of sorted(langWriteReasons)) console.log(`      existing was ${reason.padEnd(22)} ${String(n).padStart(6)}`);
  console.log(`   ${langSkips} wrong-language slots whose candidate was ALSO wrong-language → still rejected`);
  for (const [reason, n] of sorted(langSkipReasons)) console.log(`      candidate was ${reason.padEnd(21)} ${String(n).padStart(6)}`);
  if (!LANG_AWARE_OVERWRITE && langWrites > 0) {
    console.log(`   ℹ️  Set repo variable LOCAL_MT_LANG_AWARE_OVERWRITE=1 to apply these ${langWrites} writes.`);
  }
  console.log('✅ [local-mt] Local MT mop-up complete.');
}

/**
 * Direct-invocation guard — same shape as relocalize-pending-jobs.mjs, which
 * this module already imports.
 *
 * Two reasons it has to be here. (1) The pure seams above (buildMopupRequest /
 * finalizeMopupTranslation) are unit-tested, and importing the module must not
 * scan data/jobs/by-crawler and spawn Python. (2) main() calls markRunStart(),
 * and translate-run-clock.mjs documents that as "call ONLY when a script is
 * invoked directly — never on import"; without the guard, any importer seeded
 * the shared run clock with its own start time.
 */
const invokedDirectly = (() => {
  try {
    const entry = process.argv[1];
    if (!entry) return false; // node REPL / no script → not a direct invocation
    return (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
  } catch { return false; }
})();

if (invokedDirectly) {
  // Record the phase however this pass ends. A local-MT pass that ran long is the
  // usual reason the cascade later finds no window left, so its duration has to be
  // recorded even when the pass itself failed — that is exactly the run whose
  // window someone will want to explain.
  const recordLocalMtPhase = () => recordRunPhase({
    // Phase 2a and Phase 2c are the SAME script, so a bare 'local-mt' would put
    // two identically named entries either side of the cascade and leave a reader
    // to disambiguate by array index. The cascade's own entry is the divider:
    // before it this pass is the bulk translator, after it the mop-up.
    name: readRunPhases().some((phase) => phase?.name === 'cascade') ? 'local-mt-mopup' : 'local-mt-bulk',
    startedAtMs: PHASE_START_MS - RUN_START_MS,
    endedAtMs: Date.now() - RUN_START_MS,
    budgetMs: TIME_BUDGET_MS,
  });
  main().then(recordLocalMtPhase, (err) => {
    recordLocalMtPhase();
    console.error('❌ [local-mt] Mop-up failed:', err?.message || err);
    process.exit(1);
  });
}
