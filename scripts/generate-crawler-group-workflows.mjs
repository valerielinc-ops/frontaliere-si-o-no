#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * scripts/generate-crawler-group-workflows.mjs
 *
 * Generates the grouped crawler GitHub Actions workflows
 * (.github/workflows/crawler-group-NN.yml) from:
 *   - data/crawler-manifest.json              (per-crawler step manifest)
 *   - data/crawler-workflow-duration-baseline.json (historical avg durations)
 *
 * WHY: 581 individual `update-jobs-*.yml` workflows each held one of
 * GitHub Free tier's 20 concurrent-job slots for their full duration
 * (mean ~26.6min, max ~160min for Coop), starving other CI (PR tests,
 * review-loop). GitHub Actions has no parallel-step primitive: steps are
 * sequential, and unknown keys such as `background`/`wait-all` make the
 * workflow invalid before a job starts. Each crawler is therefore launched
 * from a normal `run` step as a detached process, then observed by a normal
 * `run` step that waits for its status file. The launch steps overlap inside
 * one job, so the group still holds one concurrent-job slot. The detached
 * launchers use a small per-group semaphore: a runner never has to execute
 * the whole 27-crawler group at once, while every member still gets its own
 * terminal result.
 *
 * DESIGN CONSTRAINT: every crawler's data-path selection and error-reporting
 * mechanism remains the one implemented in its own script. Each crawler's
 * entire per-crawler sequence (run script -> housekeeping -> commit descriptor
 * -> failure report) is inlined as ONE shell script body in a generated
 * launcher script, using each crawler's own
 * verbatim `run:` bodies (extracted from its original workflow) concatenated
 * in original order — nothing shared/generic is introduced, only the
 * ORIGINAL per-crawler shell fragments spliced together. After all result
 * steps, one group commit atomically persists the union of successful descriptors.
 *
 * TWO CONCURRENCY HAZARDS this generator fixes at the callsite (shared
 * receipt helpers remain compatible with standalone crawler runs):
 *
 *  1. scripts/lib/slug-history-journal.mjs writes per-run telemetry to
 *     `process.env.SLUG_HISTORY_SUMMARY_FILE || /tmp/slug-history-summary-${pid}.txt`.
 *     scripts/lib/git-commit-data.sh, when the env var is unset, falls back
 *     to `ls -t /tmp/slug-history-summary-*.txt | head -1` — the globally
 *     newest file, with NO crawler-name binding — reads it into THAT
 *     crawler's commit message, then deletes it. When multiple crawlers
 *     share one job's /tmp as concurrent detached processes, one crawler's
 *     commit step can steal + delete a sibling's telemetry file
 *     (misattributed commit-message body + silent loss). Fix: every
 *     generated launcher sets
 *     `SLUG_HISTORY_SUMMARY_FILE=/tmp/slug-history-summary-<slug>.txt`
 *     (unique per crawler name).
 *
 *  2. Per-crawler commits from the same checkout were serialized locally but
 *     still raced remotely: every sibling rebuilt from a moving origin/main,
 *     producing avoidable push_contention receipts and non-ancestor commits.
 *     Fix: successful crawlers atomically record their exact file scope under
 *     RUNNER_TEMP; one post-join invocation builds and pushes one private-index
 *     commit, then emits one receipt per successful crawler against that same
 *     ancestor commit. Failed crawlers produce no descriptor, so their partial
 *     worktree files cannot leak into the batch.
 *
 * Re-run this script any time a crawler is added/removed/renamed, or the
 * duration baseline is refreshed (see
 * data/crawler-workflow-duration-baseline.json header). Output is fully
 * deterministic given the same manifest + baseline + assignment inputs.
 *
 * Since #6482 the crawler -> group assignment is NOT re-derived on every run:
 * it is pinned in data/crawler-group-assignments.json and only reconciled
 * against the manifest, so adding or removing one crawler rewrites ONE file,
 * not all 24. See the STABLE ASSIGNMENT block below. Deliberate redistribution
 * of the whole corpus: `--rebalance`. Rebuild the pins from the committed .yml
 * (after a hand-edit or a rebase that touched a group): `--bootstrap-from-workflows`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { computeProfiledText } from './ci/apply-checkout-profiles.mjs';
import { SOURCE_RELAY_URL } from '../functions/src/sourceRelayConfig.js';
// Stessa ragione di `generate-crawler-companies.mjs`, e stesso chiamante:
// `prospect-promote.mjs` invoca entrambi in una run non presidiata e committa
// cio' che trovano sul disco. `data/crawler-group-assignments.json` e' la
// sorgente di verita' di QUALE crawler gira in QUALE finestra: troncato a meta'
// non e' un dato brutto, e' il pin dell'intera schedulazione perso, committato.
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { writeFileAtomic } from './lib/atomic-shard-write.mjs';
import { contractContentEquals } from './lib/crawler-contract-compare.mjs';
import {
  GROUP_IDS,
  canonicalJson,
  createCrawlerGenerationRoster,
  validateCrawlerGenerationRoster,
} from './lib/crawler-generation-contract.mjs';
import {
  CRAWLER_ROSTER_PATH,
  buildCrawlerRosterCardinality,
} from './lib/crawler-contract-cardinality.mjs';
import {
  GLOBAL_DATA_PIPELINE_LEASE_BUSY_EXIT,
  GLOBAL_DATA_PIPELINE_LEASE_TRANSIENT_ERROR_EXIT,
} from './lib/global-data-pipeline-lease.mjs';
import { CRAWLER_GENERATION_RECEIPT_FAILURE_EXIT } from './lib/crawler-generation-receipt.mjs';
import {
  QUARANTINE_OUTCOMES_NOTICE_TITLE,
  assertQuarantineMembership,
  loadQuarantineRegistry,
  toleratedQuarantineFailures,
} from './lib/crawler-quarantine.mjs';
import {
  CORPUS_OBSERVER_FILES,
  PORTABLE_CORPUS_SITE_PREFIX,
  assertEmittedFamiliesRegistered,
  crawlerWorkflowFilesFromContract,
  diffEmittedFamiliesAgainstRegistry,
  listPortableTreeSitePaths,
  registeredCorpusSitePaths,
} from './ci/prepare-crawler-workflow-corpus-sync.mjs';
import {
  CRAWLER_GENERATION_OBSERVER_RUNTIME_PATHS,
  CRAWLER_GENERATION_RUNTIME_PATHS,
} from './lib/crawler-generation-runtime-paths.mjs';
import { memberCrawlExitFileName, memberCrawlWatchdogFileName } from './crawler-group-generation-finalizer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const MANIFEST_PATH = path.join(REPO_ROOT, 'data/crawler-manifest.json');
const BASELINE_PATH = path.join(REPO_ROOT, 'data/crawler-workflow-duration-baseline.json');
const WORKFLOWS_DIR = path.join(REPO_ROOT, '.github/workflows');
const ASSIGNMENTS_PATH = path.join(REPO_ROOT, 'data/crawler-group-assignments.json');
// Quarantine registry (scripts/lib/crawler-quarantine.mjs): which crawlers are
// in the quarantine group, their known failures and the retired ones.
export const QUARANTINE_PATH = path.join(REPO_ROOT, 'data/crawler-quarantine.json');
const CHECKOUT_BUCKETS_PATH = path.join(REPO_ROOT, 'scripts/ci/checkout-buckets.json');
const TRANSLATE_LOGIC_PATH = path.join(WORKFLOWS_DIR, 'translate-pending-logic.yml');
// Both workflow forms use the same token expression as the canonical helper:
// an explicit input wins, while an empty dispatch input derives the run
// coordinates. Keeping the expression identical in run-name and env prevents
// an empty portable input from splitting observer identity from runtime state.
export const CRAWLER_GENERATION_TOKEN_EXPR =
  "${{ inputs.generation_token || format('{0}-{1}', github.run_id, github.run_attempt) }}";
export const CRAWLER_GENERATION_PORTABLE_TOKEN_EXPR = CRAWLER_GENERATION_TOKEN_EXPR;
export const GENERATION_TOKEN_DISPATCH_INPUT = Object.freeze({
  description: 'Generation correlation token <run_id>-<run_attempt>; leave empty on a manual dispatch to derive it from this run',
  required: false,
  default: '',
  type: 'string',
});
export const CRAWLER_GENERATION_TOKEN_PREFLIGHT_STEP_NAME = 'Validate crawler generation token before crawling';

function crawlerGenerationTokenPreflightStep() {
  return {
    name: CRAWLER_GENERATION_TOKEN_PREFLIGHT_STEP_NAME,
    run: 'node scripts/check-crawler-generation-token.mjs',
  };
}

// Runtime overrides used by the legacy crawler shell fragments. Declare them
// in both workflow forms and address them through the portable `inputs`
// context: `github.event.inputs` exists for workflow_dispatch only, while the
// same generated job is also emitted as a workflow_call reusable workflow.
const CRAWLER_RUNTIME_INPUTS = Object.freeze({
  timeout_ms: {
    description: 'Per-crawler timeout override in milliseconds (empty uses the crawler default)',
    required: false,
    default: '',
    type: 'string',
  },
  strict_localization: {
    description: 'Require localized job data (empty uses the crawler default; 1=yes, 0=no)',
    required: false,
    default: '',
    type: 'string',
  },
  scan_start_id: {
    description: 'Optional source cursor for the Armani crawler (empty uses the default)',
    required: false,
    default: '',
    type: 'string',
  },
});

// The LLM response cache is reconstructible and must not travel through git.
// Keep one cache namespace per crawler group: sibling processes in the same
// job intentionally share the restored path, while groups never overwrite one
// another's cache entry. Run coordinates make each save key unique; the
// restore prefix reuses the newest prior run for that group.
const CRAWLER_AI_CACHE_PATH = '.cache/jobs-ai-cache.json';
function crawlerAiCacheKey(groupName) {
  return `jobs-ai-cache-v1-${groupName}-\${{ github.repository }}-\${{ runner.os }}-\${{ github.run_id }}-\${{ github.run_attempt }}`;
}

function crawlerAiCacheRestoreKey(groupName) {
  return `jobs-ai-cache-v1-${groupName}-\${{ github.repository }}-\${{ runner.os }}-`;
}

function restoreCrawlerAiCacheStep(groupName) {
  return {
    name: 'Restore crawler AI cache',
    id: 'restore_crawler_ai_cache',
    'continue-on-error': true,
    uses: 'actions/cache/restore@v6',
    with: {
      path: CRAWLER_AI_CACHE_PATH,
      key: crawlerAiCacheKey(groupName),
      'restore-keys': crawlerAiCacheRestoreKey(groupName),
    },
  };
}

function saveCrawlerAiCacheStep(groupName) {
  return {
    name: 'Save crawler AI cache',
    if: `always() && hashFiles('${CRAWLER_AI_CACHE_PATH}') != ''`,
    'continue-on-error': true,
    uses: 'actions/cache/save@v6',
    with: {
      path: CRAWLER_AI_CACHE_PATH,
      key: crawlerAiCacheKey(groupName),
    },
  };
}

// Per-company translation responses are runtime-only and must not travel
// through the crawler's git commit path. Keep one immutable Actions-cache
// namespace per crawler group so sibling jobs share the restored directory
// without colliding with another group; a miss only costs retranslation.
const TRANSLATION_CACHE_PATH = 'data/translation-cache';
function translationCacheKey(cacheNamespace) {
  return `translation-cache-v1-${cacheNamespace}-\${{ github.run_id }}-\${{ github.run_attempt }}`;
}

function translationCacheRestoreStep(cacheNamespace) {
  const keyPrefix = `translation-cache-v1-${cacheNamespace}`;
  return {
    name: 'Restore per-company translation cache',
    id: 'translation_cache_restore',
    'continue-on-error': true,
    uses: 'actions/cache/restore@v6',
    with: {
      path: TRANSLATION_CACHE_PATH,
      key: translationCacheKey(cacheNamespace),
      'restore-keys': `${keyPrefix}-`,
    },
  };
}

function translationCachePrepareStep() {
  return {
    name: 'Prepare per-company translation cache',
    if: 'always()',
    env: {
      TRANSLATION_CACHE_MATCHED_KEY: '${{ steps.translation_cache_restore.outputs.cache-matched-key }}',
    },
    run: [
      `mkdir -p ${TRANSLATION_CACHE_PATH}`,
      'if [ -n "$TRANSLATION_CACHE_MATCHED_KEY" ]; then',
      '  echo "✅ Per-company translation cache restored: $TRANSLATION_CACHE_MATCHED_KEY"',
      '  echo "translation-cache: hit ($TRANSLATION_CACHE_MATCHED_KEY)" >> "$GITHUB_STEP_SUMMARY"',
      'else',
      '  echo "ℹ️ Per-company translation cache miss; translations will repopulate it."',
      '  echo "translation-cache: miss" >> "$GITHUB_STEP_SUMMARY"',
      'fi',
    ].join('\n'),
  };
}

function translationCacheSaveStep(ifExpression, cacheNamespace) {
  return {
    name: 'Save per-company translation cache',
    if: ifExpression,
    'continue-on-error': true,
    uses: 'actions/cache/save@v6',
    with: {
      path: TRANSLATION_CACHE_PATH,
      key: translationCacheKey(cacheNamespace),
    },
  };
}

function normalizeCrawlerInputReferences(value) {
  return typeof value === 'string'
    ? value
      .replaceAll('github.event.inputs.skip_ai_translation', 'inputs.skip_ai_translation')
      .replaceAll('github.event.inputs.timeout_ms', 'inputs.timeout_ms')
      .replaceAll('github.event.inputs.strict_localization', 'inputs.strict_localization')
      .replaceAll('github.event.inputs.scan_start_id', 'inputs.scan_start_id')
    : value;
}

function crawlerRuntimeInputsForGroup(members) {
  const inputs = structuredClone(CRAWLER_RUNTIME_INPUTS);
  if (!members.some((member) => member.slug === 'giorgio-armani')) delete inputs.scan_start_id;
  return inputs;
}
const PORTABLE_CORPUS_DIR = path.join(REPO_ROOT, '.github/corpus-workflows');
const PORTABLE_CONTRACT_PATH = path.join(PORTABLE_CORPUS_DIR, 'contract.json');
const CORPUS_OBSERVER_SITE_SOURCES = new Map([
  ['observers/scripts/crawler-generation-observer-selector.mjs', 'scripts/crawler-generation-observer-selector.mjs'],
  ['observers/scripts/lib/canonical-json-digest.mjs', 'scripts/lib/canonical-json-digest.mjs'],
  ['observers/scripts/lib/crawler-generation-group-ids.mjs', 'scripts/lib/crawler-generation-group-ids.mjs'],
  ['observers/scripts/lib/crawler-generation-observer-report.mjs', 'scripts/lib/crawler-generation-observer-report.mjs'],
  ['observers/scripts/lib/crawler-generation-token.mjs', 'scripts/lib/crawler-generation-token.mjs'],
  ['observers/scripts/lib/github-actions-read-client.mjs', 'scripts/lib/github-actions-read-client.mjs'],
]);
const CRAWLER_GENERATION_ROSTER_PATH = path.join(REPO_ROOT, 'scripts/ci/crawler-generation-roster.json');
const CRAWLER_GENERATION_ARTIFACT_RETENTION_DAYS = 14;
const CRAWLER_GENERATION_LEDGER_PATH = 'data/crawler-generation-ledger.jsonl';

const SITE_REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
const CROSS_REPO_BACKOFF_SECONDS = 30;
const SHA1_COMMIT_RE = /^[a-f0-9]{40}$/u;

// Private Firebase relay for sources that refuse or block CI egress (FU-015,
// site 10831; function in functions/src/jobsSourceRelay.js, PR 10631). The
// owner provisioned Workload Identity Federation on 2026-10-05: pool
// `github-actions`, provider `github` (repository condition: the corpus and
// this site), and a service account whose only grant is `roles/run.invoker`
// on `jobsSourceRelay`. Cloud Run accepts as ID-token audience "the URL of the
// receiving service or a configured custom audience" (Cloud Run docs,
// authenticating/service-to-service); the default accepted audience is the
// Google-generated `run.app` URL (configuring/custom-audiences). The
// cloudfunctions.net alias is not documented as an audience, so the relay is
// both called and targeted through its run.app URL.
export const SOURCE_RELAY_CRAWLER_SLUGS = Object.freeze(['axa', 'stadt-chur', 'has-healthcare', 'alten']);
export { SOURCE_RELAY_URL };
export const SOURCE_RELAY_WORKLOAD_IDENTITY_PROVIDER =
  'projects/957502085858/locations/global/workloadIdentityPools/github-actions/providers/github';
export const CORPUS_SOURCE_RELAY_WORKLOAD_IDENTITY_PROVIDER =
  'projects/957502085858/locations/global/workloadIdentityPools/corpus-github-actions/providers/github';
export const SOURCE_RELAY_SERVICE_ACCOUNT = 'jobs-source-relay-ci@frontaliere-ticino.iam.gserviceaccount.com';
// google-github-actions/auth v2.1.13 (the commit the `v2` tag points to),
// pinned by SHA because this third-party action handles a credential.
export const SOURCE_RELAY_AUTH_ACTION = 'google-github-actions/auth@c200f3691d83b41bf9bbd8638997a462592937ed';
export const SOURCE_RELAY_AUTH_STEP_ID = 'source_relay_auth';
export const SOURCE_RELAY_ADMISSION_STEP_ID = 'source_relay_admission';
// Workday crawlers (#20279): Workday answers HTTP 429 to GitHub runner egress,
// so these members may fall back to the same relay (a different egress, hence
// compatible with the #19723 contract) once the direct tenant circuit opens
// (scripts/lib/ats-clients/workday-client.mjs). Unlike required-relay sources above
// the relay is an optional rescue here, not the only path: no
// JOBS_SOURCE_RELAY_REQUIRED, so a failed auth step leaves the direct crawl
// untouched. The list is the set of roster crawlers whose update script reaches
// the Workday client through its imports; tests/crawler-source-relay-wif.test.ts
// recomputes it and fails on drift.
export const WORKDAY_RELAY_CRAWLER_SLUGS = Object.freeze([
  'abbott',
  'alcon',
  'ardian',
  'arxada',
  'berner-montage',
  'bossard',
  'bracco',
  'capri-holdings',
  'csl-behring',
  'eraneos',
  'everest-re',
  'ferring',
  'fielmann',
  'fnz',
  'galderma',
  'georg-fischer',
  'huntsman',
  'imerys',
  'julius-baer',
  'kone',
  'ksb',
  'lindt-spruengli',
  'logitech',
  'lombard-odier',
  'lonza',
  'medbase',
  'medtronic',
  'novartis',
  'nvidia-zurich',
  'otis',
  'roche',
  'siegfried',
  'siemens-healthineers',
  'stryker',
  'sulzer',
  'swiss-life',
  'temenos',
  'trafigura',
  'vontobel',
]);
const WORKDAY_RELAY_SLUG_SET = new Set(WORKDAY_RELAY_CRAWLER_SLUGS);
const SOURCE_RELAY_SLUG_SET = new Set([...SOURCE_RELAY_CRAWLER_SLUGS, ...WORKDAY_RELAY_CRAWLER_SLUGS]);

function sourceRelayMembers(members) {
  return members.filter((crawler) => SOURCE_RELAY_SLUG_SET.has(crawler.slug));
}

/**
 * Mint the Google ID token for the relay's private Cloud Run invoker gate.
 * `continue-on-error` keeps a failed exchange inside the relay members: every
 * sibling crawler still launches, while each relay member receives an empty
 * token and its assertSourceRelayReady() fails it loudly. No credentials file
 * and no exported variables: GOOGLE_APPLICATION_CREDENTIALS already points at
 * the Firebase service account for every crawler of the group.
 */
export function sourceRelayAuthStep(relaySlugs) {
  return {
    name: `Authenticate the jobs source relay (${relaySlugs.join(', ')})`,
    id: SOURCE_RELAY_AUTH_STEP_ID,
    if: "steps.crawler_group_setup.outcome == 'success'",
    'continue-on-error': true,
    uses: SOURCE_RELAY_AUTH_ACTION,
    with: {
      workload_identity_provider: SOURCE_RELAY_WORKLOAD_IDENTITY_PROVIDER,
      service_account: SOURCE_RELAY_SERVICE_ACCOUNT,
      token_format: 'id_token',
      id_token_audience: SOURCE_RELAY_URL,
      id_token_include_email: true,
      create_credentials_file: false,
      export_environment_variables: false,
    },
  };
}

/** Fail required-relay groups closed; optional Workday-only groups keep direct crawl available. */
export function sourceRelayAdmissionStep(relaySlugs, { hasRequiredRelay = true } = {}) {
  return {
    name: `Wait for jobs source relay admission (${relaySlugs.join(', ')})`,
    id: SOURCE_RELAY_ADMISSION_STEP_ID,
    if: "steps.crawler_group_setup.outcome == 'success'",
    ...(hasRequiredRelay ? {} : { 'continue-on-error': true }),
    'timeout-minutes': 3,
    env: {
      JOBS_SOURCE_RELAY_URL: SOURCE_RELAY_URL,
      JOBS_SOURCE_RELAY_ID_TOKEN: `\${{ steps.${SOURCE_RELAY_AUTH_STEP_ID}.outputs.id_token }}`,
    },
    run: 'node scripts/lib/source-relay-admission.mjs',
  };
}

/** Env added only to a relay member's launch step (read by scripts/lib/source-relay-fetch.mjs). */
export function sourceRelayStepEnv(slug) {
  return {
    JOBS_SOURCE_RELAY_URL: SOURCE_RELAY_URL,
    JOBS_SOURCE_RELAY_ID_TOKEN: `\${{ steps.${SOURCE_RELAY_AUTH_STEP_ID}.outputs.id_token }}`,
    // Workday members treat the relay as an optional fallback (see above).
    ...(WORKDAY_RELAY_SLUG_SET.has(slug) ? {} : { JOBS_SOURCE_RELAY_REQUIRED: '1' }),
  };
}

/**
 * A job-level `permissions:` block replaces the workflow-level one, so the job
 * that needs `id-token: write` restates its entry point's own permissions and
 * adds only that scope. Groups without a relay member keep no job block.
 */
export function withSourceRelayJobPermissions(workflowPermissions) {
  return { ...workflowPermissions, 'id-token': 'write' };
}

// Group 07 has two legacy source slugs whose data-slice identities are the
// canonical names consumed by the generation observer. Keep this translation
// explicit and closed: every other crawler keeps its source slug as its step
// id, and a mapped scope must still match the declared housekeeping scope.
const CRAWLER_STEP_ID_OVERRIDES = Object.freeze({
  guess: 'guess-europe',
  vf: 'vf-international-the-north-face-timberland',
});

// Solo bucket misurati e confermati estranei al ciclo crawler. L'allowlist e'
// deliberatamente sulle ESCLUSIONI: un nuovo bucket di checkout-buckets.json
// resta incluso by default, quindi non puo' sparire in silenzio dal runner.
const CROSS_REPO_SAFE_EXCLUDED_BUCKETS = new Set([
  'public/images/',
  'data/seo-404-compat/',
  'data/translation-cache/',
  'packages/articles/content/',
  'docs/',
  'public/data/',
  'data/related-search-candidates.json',
  'data/cf-hot-404s.json',
  'data/dist-size-history.jsonl',
  'data/evidence-index.json',
  'data/health-premiums/',
]);

// The crawler-generation ledger is an append-only baseline read after the
// finalizer. Keep it explicit in every sparse profile, after the exclusions:
// a blobless checkout can retain the HEAD tree entry while leaving its blob
// unavailable, making the validator fail before the first ledger write.
const CROSS_REPO_REQUIRED_BASELINE_PATHS = Object.freeze([
  'data/crawler-generation-ledger.jsonl',
]);

export const GROUP_COUNT = GROUP_IDS.length;
// Coop's ~160min run is a wall-clock outlier ~2.75x the next-longest crawler,
// far above the corpus. Bundling it into an otherwise-balanced group would
// make that group's wall-clock dominated entirely by Coop, wasting the slot
// budget of every OTHER crawler bundled with it. Isolate any crawler whose
// avg duration exceeds this multiple of the corpus median into its own
// single-member group instead.
export const OUTLIER_MEDIAN_MULTIPLE = 4;
// GitHub Actions hard job timeout is 360min (6h). Keep meaningful margin.
export const JOB_TIMEOUT_MINUTES = 340;
export const SAFETY_CEILING_MS = JOB_TIMEOUT_MINUTES * 60 * 1000;
const CRAWLER_WORKER_WATCHDOG_MARGIN_MINUTES = 10;
const CRAWLER_WORKER_WATCHDOG_MAX_MINUTES = JOB_TIMEOUT_MINUTES - CRAWLER_WORKER_WATCHDOG_MARGIN_MINUTES;
const CRAWLER_TARGET_TIMEOUT_MAX_MINUTES = CRAWLER_WORKER_WATCHDOG_MAX_MINUTES - CRAWLER_WORKER_WATCHDOG_MARGIN_MINUTES;
// A group contains up to 28 crawlers and several of them run Chromium, large
// parsers, or AI translation. Starting every detached process together can
// exhaust a hosted runner and surface as a bare SIGTERM/exit 143. Four active
// crawler bodies leave headroom for the runner and still keep the measured
// group wall-clock comfortably below the 340-minute job budget. Groups 15 and
// 16 are explicitly placed in a three-body resource lane: this is a concurrency
// split, not a quarantine, and every member remains scheduled and attributable.
// Groups 15 and 16 have a fixed 30-member roster contract in addition to their
// three-worker resource lane. New members must be placed in another group so
// their measured lane budget remains the one this contract covers.
// Group 24 is the roster-sensitive exception: its current 30 members all use
// the 74-minute fallback watchdog, so eight slots bound the worst case to four
// waves (296 minutes) instead of five waves (370 minutes) at seven slots.
// Group 11 hit the 9 GiB task memory ceiling. The runner-wide cap can raise its
// four requested slots to six; keep it at three so the shared runner preserves
// this per-group limit instead of promoting it to the global cap.
export const CRAWLER_GROUP_MAX_PARALLEL = 4;
export const CRAWLER_GROUP_PARALLEL_CAPS = Object.freeze({
  11: 3,
  15: 3,
  16: 3,
  24: 8,
});
export const CRAWLER_GROUP_ROSTER_CAPS = Object.freeze({
  15: 30,
  16: 30,
  24: 32, // Eight slots, at most four waves of the fallback watchdog.
});

export function crawlerGroupMaxParallel(groupIndex) {
  const configured = CRAWLER_GROUP_PARALLEL_CAPS[groupIndex];
  return Number.isInteger(configured) && configured > 0
    ? configured
    : CRAWLER_GROUP_MAX_PARALLEL;
}

function loadJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/**
 * Keep a verified provenance marker only when regeneration produced the same
 * contract apart from that marker. A new source revision or any generated
 * artifact change must return to the unverified state until the provenance
 * verifier runs again.
 */
export function preserveSourceCommitVerification(contract, contractPath) {
  if (!contractPath || !fs.existsSync(contractPath)) return contract;

  let existing;
  try {
    existing = loadJson(contractPath);
  } catch {
    return contract;
  }
  if (existing?.sourceCommitVerified !== true) return contract;

  const existingWithoutVerification = { ...existing };
  delete existingWithoutVerification.sourceCommitVerified;
  const generatedWithoutVerification = { ...contract };
  delete generatedWithoutVerification.sourceCommitVerified;
  if (canonicalJson(existingWithoutVerification) !== canonicalJson(generatedWithoutVerification)) {
    return contract;
  }
  return { ...contract, sourceCommitVerified: true };
}

/** Resolve the exact site revision whose generated artifacts are observed. */
export function resolveCrawlerContractSource({ sourceCommit, sourceRef } = {}) {
  let commit = sourceCommit || process.env.CRAWLER_SOURCE_COMMIT || process.env.GITHUB_SHA;
  if (!commit) {
    try {
      commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    } catch (error) {
      throw new Error(`cannot resolve crawler contract source commit: ${error.message}`);
    }
  }
  if (!SHA1_COMMIT_RE.test(String(commit))) {
    throw new Error(`crawler contract sourceCommit must be a 40-character source commit SHA, got ${JSON.stringify(commit)}`);
  }

  const githubRef = String(process.env.GITHUB_REF || '').replace(/^refs\/heads\//u, '');
  const ref = sourceRef || process.env.CRAWLER_SOURCE_REF || process.env.GITHUB_REF_NAME || githubRef || 'main';
  if (!ref || /\s/u.test(String(ref))) {
    throw new Error(`crawler contract sourceRef must be a non-empty ref without whitespace, got ${JSON.stringify(ref)}`);
  }
  return { sourceCommit: String(commit), sourceRef: String(ref) };
}

// Il contratto committato e' la lineage che il corpus rilegge
// (`scripts/ci/verify-crawler-contract-provenance.mjs`): non puo' indicare il
// merge sintetico di una pull request. In un evento `pull_request` GITHUB_SHA e
// GITHUB_REF_NAME descrivono `refs/pull/<N>/merge`, un commit che GitHub
// ricalcola a ogni push e che main non conterra' mai: cosi' la PR 11227 ha
// portato `sourceRef: "11227/merge"` su main e nel lockstep del corpus.
const PULL_REQUEST_REF_RE = /^(?:refs\/)?pull\/\d+\/|^\d+\/(?:merge|head)$/u;

/** Reject a contract source that names a pull request merge instead of a branch revision. */
export function assertCommittedContractSource(source, env = process.env) {
  const remedy = 'regenerate with CRAWLER_SOURCE_REF=main CRAWLER_SOURCE_COMMIT="$(git merge-base origin/main HEAD)"';
  if (PULL_REQUEST_REF_RE.test(String(source.sourceRef))) {
    throw new Error(`crawler contract sourceRef ${JSON.stringify(source.sourceRef)} is a pull request ref, not a branch: ${remedy}`);
  }
  if (!env.CRAWLER_SOURCE_COMMIT && /^pull_request/u.test(String(env.GITHUB_EVENT_NAME || ''))
    && source.sourceCommit === env.GITHUB_SHA) {
    throw new Error(`crawler contract sourceCommit ${source.sourceCommit} is the synthetic merge commit of a pull_request run: ${remedy}`);
  }
  return source;
}

/**
 * ---------------------------------------------------------------------------
 * STABLE ASSIGNMENT (#6482) — why packGroups() no longer decides membership on
 * a normal run.
 * ---------------------------------------------------------------------------
 *
 * packGroups() below is a GLOBAL bin-pack: its phase 2 deals the tail of the
 * duration-sorted corpus round-robin across the groups. That makes every
 * crawler's group a function of its POSITION in the sorted corpus, so removing
 * (or adding) a single crawler shifts every crawler after it by one slot and
 * reshuffles all 24 groups at once. Measured on #6482: dropping one entry
 * (`eoc-candidati-posizioni`) from data/crawler-manifest.json moved 14 crawlers
 * out of crawler-group-02 and 14 different ones in, and rewrote all 24 files
 * (~5000 lines) — an unreviewable diff that changes WHICH crawler runs in WHICH
 * window in production, which nobody asked for. The practical outcome was the
 * worst of both worlds: the .yml got hand-edited instead (PR #6484), leaving
 * the generator even further adrift from its own output.
 *
 * Fix: the membership decision is PERSISTED, in
 * data/crawler-group-assignments.json, as an ORDERED member list per group
 * (order matters too — it is the order of the generated crawler launchers, so
 * re-sorting it would rewrite every file for no reason). On a normal run the
 * generator READS that file:
 *
 *   - a crawler already pinned stays exactly where it is, at the same position;
 *   - a crawler removed from the manifest is spliced out of its own group only;
 *   - a crawler new to the manifest is APPENDED to one group, chosen
 *     deterministically (fewest members, then lowest wall-clock, then lowest
 *     index) so the choice never depends on corpus ordering;
 *   - the reconciled file is written back, so the pins cannot drift from the
 *     manifest without the drift showing up in the same commit.
 *
 * The diff of a one-crawler change is therefore one group's file, not all 24.
 *
 * packGroups() is NOT dead: `--rebalance` runs it and overwrites the pins with
 * its result. That is the deliberate, reviewed "redistribute the whole corpus"
 * action — it simply no longer happens by accident on every unrelated edit.
 */

/**
 * Read the pin file. Missing file = no pins (every crawler is treated as new).
 *
 * `doc.groupCount` must match the caller's `groupCount`: a foreign/stale pin
 * file whose `groups` array has a different length would otherwise be
 * silently reshaped by the `Array.from({ length: groupCount }, ...)` below —
 * truncating any groups past `groupCount` (their crawlers would reappear as
 * `added` on the next reconcile, an untraceable reshuffle) or padding with
 * empty groups if it has fewer. That is exactly the class of silent-drift bug
 * the pin file exists to prevent (#6482), so a mismatch fails loudly instead.
 */
function loadAssignments(assignmentsPath, groupCount) {
  if (!fs.existsSync(assignmentsPath)) {
    return Array.from({ length: groupCount }, () => []);
  }
  const doc = loadJson(assignmentsPath);
  if (doc.groupCount !== groupCount) {
    throw new Error(
      `loadAssignments: ${assignmentsPath} has groupCount=${doc.groupCount}, expected ${groupCount} — ` +
        'refusing to silently truncate/pad a mismatched pin file. If this is deliberate, ' +
        're-run with --rebalance or --bootstrap-from-workflows to regenerate the pins.',
    );
  }
  const groups = Array.isArray(doc.groups) ? doc.groups : [];
  return Array.from({ length: groupCount }, (_, i) =>
    Array.isArray(groups[i]) ? groups[i].filter((s) => typeof s === 'string') : [],
  );
}

/**
 * Il documento, separato dalla sua serializzazione.
 *
 * Serve perche' la scrittura passa da `writeJsonAtomic`, che vuole il valore e
 * non la stringa. La forma emessa e' identica a prima —
 * `JSON.stringify(doc, null, 2)` + newline — quindi il passaggio non produce
 * nessun diff su `data/crawler-group-assignments.json`.
 */
function assignmentsDoc(memberSlugsByGroup) {
  return {
    _comment: [
      'PINNED crawler -> group assignment. Source of truth for which crawler runs in which',
      'crawler-group-NN.yml, and in which position (position = order of the generated',
      'crawler launchers). Maintained BY scripts/generate-crawler-group-workflows.mjs: edit',
      'data/crawler-manifest.json and re-run the generator, never hand-edit this file.',
      'A deliberate redistribution of the whole corpus is an explicit --rebalance run (#6482).',
    ].join(' '),
    groupCount: memberSlugsByGroup.length,
    groups: memberSlugsByGroup,
  };
}

/**
 * Reconcile the pinned assignment against the crawlers actually in the manifest.
 *
 * Returns `{ groups, assignments, added, removed }`, where `groups` has exactly
 * the `{ members, wallClockMs }` shape packGroups() returns, so nothing
 * downstream needs to know which of the two produced it.
 *
 * A slug pinned in two groups (hand-edit accident) is kept at its FIRST position
 * only: tolerating the duplicate would emit the same crawler twice in one job,
 * i.e. two concurrent `git commit` racers on the same data file.
 */
export function assignGroupsStable(
  crawlers,
  pinnedGroups,
  medianMs,
  { reservedGroupIndexes = [], groupMemberCaps = {} } = {},
) {
  const bySlug = new Map(crawlers.map((c) => [c.slug, c]));
  const groupCount = pinnedGroups.length;
  const memberSlugsByGroup = Array.from({ length: groupCount }, () => []);
  const placed = new Set();
  const duplicatesDiscarded = [];

  // Pass 1: keep every pin that still matches a manifest crawler, at its
  // recorded position. Pins whose crawler left the manifest simply do not
  // survive this pass — that is the "a removal touches one file" property.
  // A slug already `placed` here can only mean an earlier group in this same
  // pass pinned it too (pass 2 hasn't run yet) — a duplicate pin, tracked so
  // the CLI can surface a self-heal that would otherwise be silent.
  for (let i = 0; i < groupCount; i++) {
    for (const slug of pinnedGroups[i]) {
      if (!bySlug.has(slug)) continue;
      if (placed.has(slug)) {
        duplicatesDiscarded.push(slug);
        continue;
      }
      memberSlugsByGroup[i].push(slug);
      placed.add(slug);
    }
  }

  const removed = pinnedGroups.flat().filter((slug) => !bySlug.has(slug));

  // Pass 2: crawlers the pin file has never seen. Sorted by slug (NOT by
  // duration): a stable, input-order-independent order, so promoting two
  // crawlers in either order lands on the same assignment.
  const added = crawlers.map((c) => c.slug).filter((slug) => !placed.has(slug)).sort();

  // A group holding a single genuine duration outlier (Coop's ~160min) is
  // reserved: its whole reason to exist is that nothing else pays that
  // wall-clock. Never grow it by accident.
  // The quarantine group is reserved too (data/crawler-quarantine.json): a new
  // crawler is not a known failure, and landing there would hide its first red
  // behind a group that was red for other reasons. Before the registry existed
  // group 24 was simply the smallest one, and anicura/fisba/protectas were
  // placed into it by this very rule.
  const reserved = new Set(reservedGroupIndexes);
  const isReserved = (i) => {
    const memberCap = groupMemberCaps[i];
    const atMemberCap = Number.isSafeInteger(memberCap) && memberCap >= 0
      && memberSlugsByGroup[i].length >= memberCap;
    return reserved.has(i) || atMemberCap || (memberSlugsByGroup[i].length === 1 &&
      (bySlug.get(memberSlugsByGroup[i][0])?.durationMs ?? 0) > medianMs * OUTLIER_MEDIAN_MULTIPLE);
  };

  const wallClockOf = (i) =>
    memberSlugsByGroup[i].reduce((max, slug) => Math.max(max, bySlug.get(slug)?.durationMs ?? 0), 0);

  for (const slug of added) {
    let target = -1;
    for (let i = 0; i < groupCount; i++) {
      if (isReserved(i)) continue;
      if (target === -1) {
        target = i;
        continue;
      }
      const size = memberSlugsByGroup[i].length;
      const best = memberSlugsByGroup[target].length;
      if (size < best || (size === best && wallClockOf(i) < wallClockOf(target))) target = i;
    }
    // Every group reserved (only reachable with a tiny corpus): fail loudly
    // rather than silently growing a reserved group. A silent fallback to
    // group 0 would violate the "never grow a reserved outlier group"
    // invariant this function exists to enforce, whether or not group 0
    // itself happens to be reserved.
    if (target === -1) {
      throw new Error(
        `assignGroupsStable: cannot place '${slug}' — every group is reserved for a duration outlier`,
      );
    }
    memberSlugsByGroup[target].push(slug);
    placed.add(slug);
  }

  const groups = memberSlugsByGroup.map((slugs) => {
    const members = slugs.map((s) => bySlug.get(s));
    return {
      members,
      wallClockMs: members.reduce((max, m) => Math.max(max, m.durationMs), 0),
    };
  });

  return { groups, assignments: memberSlugsByGroup, added, removed, duplicatesDiscarded };
}

/**
 * Bin-pack crawlers into `groupCount` groups. Group wall-clock = MAX member
 * duration (crawler processes run concurrently, not summed) — NOT a sum, so
 * standard LPT-for-makespan-by-sum does not directly apply: once a group's
 * bottleneck (its largest member so far) is set, adding any SMALLER member
 * is "free" in the max-cost metric. A naive "always add to the group with
 * the current lowest wallClockMs" greedy therefore degenerates: after every
 * group has one anchor member, it keeps picking whichever anchor happens to
 * be smallest-so-far and dumps the entire remaining corpus into it (verified
 * during development — 22 groups of 1 + 1 group of 559).
 *
 * Strategy actually used:
 *  1. Split off genuine duration outliers (> OUTLIER_MEDIAN_MULTIPLE *
 *     median) into their own singleton groups (e.g. Coop's ~160min run,
 *     ~6.5x the corpus median and ~1.85x the next-longest crawler).
 *  2. Sort the remainder descending by duration and deal the top
 *     `groupCount` of them one per group as "anchors" (this alone already
 *     minimizes the max bottleneck per group, same idea as LPT).
 *  3. For every item after that, balance by MEMBER COUNT (round-robin: pick
 *     the group with the fewest members so far, ties broken by lowest
 *     wallClockMs) rather than by wallClockMs — because wallClockMs no
 *     longer moves for any group once its anchor exceeds the new item's
 *     duration, so it stops being a useful signal past the anchor phase.
 *     This keeps every group's wall-clock bounded by its anchor while
 *     spreading the (much larger) tail of small/medium crawlers evenly
 *     across all groups instead of piling them into one.
 */
export function packGroups(crawlers, groupCount, medianMs) {
  const sorted = [...crawlers].sort((a, b) => b.durationMs - a.durationMs);

  const outliers = [];
  const rest = [];
  for (const c of sorted) {
    if (c.durationMs > medianMs * OUTLIER_MEDIAN_MULTIPLE) {
      outliers.push(c);
    } else {
      rest.push(c);
    }
  }

  // Reserve one singleton group per outlier, but never so many that fewer
  // than 1 group remains for everyone else.
  const maxOutlierGroups = Math.max(0, groupCount - 1);
  const isolatedOutliers = outliers.slice(0, maxOutlierGroups);
  const foldedBackOutliers = outliers.slice(maxOutlierGroups);

  const groups = [];
  for (const o of isolatedOutliers) {
    groups.push({ members: [o], wallClockMs: o.durationMs });
  }

  const remainingGroupCount = groupCount - groups.length;
  const regularGroups = [];
  for (let i = 0; i < remainingGroupCount; i++) {
    regularGroups.push({ members: [], wallClockMs: 0 });
  }
  groups.push(...regularGroups);

  const toPlace = [...foldedBackOutliers, ...rest].sort((a, b) => b.durationMs - a.durationMs);

  // Phase 1 (anchors): deal the next-longest items one per regular group,
  // establishing each group's initial bottleneck. Minimizes the max.
  const anchorCount = Math.min(regularGroups.length, toPlace.length);
  for (let i = 0; i < anchorCount; i++) {
    const item = toPlace[i];
    const target = regularGroups[i];
    target.members.push(item);
    target.wallClockMs = Math.max(target.wallClockMs, item.durationMs);
  }

  // Phase 2 (spread tail by count): every remaining item goes to the
  // currently-smallest-membership group, tie-broken by lowest wallClockMs,
  // so the long tail of small/medium crawlers is spread evenly instead of
  // collapsing into whichever anchor happens to be smallest.
  for (let i = anchorCount; i < toPlace.length; i++) {
    const item = toPlace[i];
    regularGroups.sort((a, b) => (a.members.length - b.members.length) || (a.wallClockMs - b.wallClockMs));
    const target = regularGroups[0];
    target.members.push(item);
    target.wallClockMs = Math.max(target.wallClockMs, item.durationMs);
  }

  return groups;
}

/** Render a single YAML `run:` block body with correct indentation. */
function indentBlock(text, spaces) {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line) => (line.length ? pad + line : line))
    .join('\n');
}

function validateTargetTimeoutMinutes(crawler) {
  if (crawler.targetTimeoutMinutes == null) return null;
  const minutes = Number(crawler.targetTimeoutMinutes);
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > CRAWLER_TARGET_TIMEOUT_MAX_MINUTES) {
    throw new Error(
      `${crawler.slug}: targetTimeoutMinutes must be a positive integer at or below the ${CRAWLER_TARGET_TIMEOUT_MAX_MINUTES} minute target ceiling (the ${CRAWLER_WORKER_WATCHDOG_MARGIN_MINUTES} minute watchdog margin must fit below the ${CRAWLER_WORKER_WATCHDOG_MAX_MINUTES} minute worker ceiling)`,
    );
  }
  return minutes;
}

const CRAWLER_SHELL_PREAMBLE = Object.freeze(['set -uo pipefail', 'set +e', '']);

// GROUP_SHARED_PRECONDITION, exit 43 from scripts/lib/git-commit-data.sh (see
// that file's exit-code header for the full rationale). The deferred-commit
// branch pushes nothing: it only writes this crawler's descriptor for the
// group's single atomic commit, so every failure it can report is a property
// of the SHARED job environment and every sibling crawler in the group hits
// it in the same run.
//
// WHY IT IS CARVED OUT OF THE PER-CRAWLER ISSUE GATE. `Crawler Failure: Run
// <slug>` carries a per-crawler title on purpose — dedup, the
// consecutive-failure gate and close-recovered-failure-issues.mjs all key on
// it — so N crawlers observing ONE shared fault mint N titles that no dedup
// can ever collapse. Measured on corpus run 33585044260 (group 05): 27 of 27
// crawler steps failed with "crawler group defer mode could not persist its
// commit descriptor" AFTER all 27 crawls had succeeded, and the reporter fired
// 27 times — site #6857 (faulhaber) and #6953 (ipersonal) are two of the
// resulting priority:high issues, both for crawlers that had scraped fine.
// Same shape as the 2026-07-10 push-contention flood that produced exit 42,
// which is why the remedy is the same: one shared fault must produce one
// signal, not one per crawler.
//
// UNLIKE 42, THE STEP STAYS RED. Contention self-heals next cycle, so 42 exits
// 0; a shared precondition does not, and the group's data was not persisted.
// Keeping the step non-zero keeps the run `conclusion == failure`, which is
// what the corpus' central scan-failed-runs.mjs consumes to open exactly ONE
// `Workflow Failure: <group>` issue for the run. Suppressing here therefore
// consolidates the signal, it does not silence it.
const GROUP_SHARED_PRECONDITION_EXIT = 43;
const GLOBAL_LEASE_BUSY_EXIT = GLOBAL_DATA_PIPELINE_LEASE_BUSY_EXIT;
const GLOBAL_LEASE_TRANSIENT_ERROR_EXIT = GLOBAL_DATA_PIPELINE_LEASE_TRANSIENT_ERROR_EXIT;
const RECEIPT_FAILURE_EXIT = CRAWLER_GENERATION_RECEIPT_FAILURE_EXIT;
// A token-bound group must finish its commit in the same generation. The
// helper already retries individual pushes, but a whole group can still lose
// the final ref race after that budget. Retry the complete atomic operation a
// few times so a transient convoy or receipt-write failure does not leave a
// green run with an orphaned receipt; exhaustion remains a real workflow
// failure.
export const TOKEN_BOUND_COMMIT_RETRY_ATTEMPTS = 3;
export const TOKEN_BOUND_COMMIT_RETRY_DELAY_SECONDS = 15;
// Runner shutdown (SIGTERM) is a fourth systemic class. A hosted runner can
// terminate every detached worker in the same wave, so exit 143 is not a
// per-crawler fault and must not create one issue per sibling.
const RUNNER_SHUTDOWN_EXIT = 143;
// GNU timeout returns 124 when the bounded command reaches its deadline. Keep
// that code through nested timeout wrappers: it is an actionable target
// timeout, not the generic status 1 that used to erase the distinction in the
// durable crawler status and aggregate summary.
const TARGET_TIMEOUT_EXIT = 124;
// CR-04b — the exit of the CRAWL alone, for the delivery verdict. The worker
// records `<slug>.status` = exit of the whole member body, which is 1 both for
// a failed crawl and for a crawl that succeeded but whose commit descriptor
// failed (and 43 for the shared precondition): nothing told the two apart, so
// the finalizer (readMemberCrawlOutcomes in
// scripts/crawler-group-generation-finalizer.mjs) could not separate
// «crawl failed» from «crawl fine, delivery lost». The worker exports the
// target path (keyed by the roster crawler id, memberCrawlExitFileName) and
// the body writes `crawler_exit` there atomically right after capturing it.
// Unset variable (body run by hand, test fixture without an id) = no file,
// which the reader treats as `unknown` (fail closed). A failed write never
// changes the body's exit: `crawler_exit` is already captured and nothing
// below reads `$?` from this block.
const MEMBER_CRAWL_EXIT_FILE_ENV = 'CRAWLER_MEMBER_CRAWL_EXIT_FILE';
function recordMemberCrawlExitLines(slug, exitExpression) {
  const target = `\${${MEMBER_CRAWL_EXIT_FILE_ENV}}`;
  return [
    // `:-`: the body runs under `set -u`, where an unset variable is fatal.
    `if [ -n "\${${MEMBER_CRAWL_EXIT_FILE_ENV}:-}" ]; then`,
    `  crawl_exit_tmp="${target}.tmp.$$"`,
    `  if ! { printf '%s\\n' "${exitExpression}" > "$crawl_exit_tmp" && mv -f "$crawl_exit_tmp" "${target}"; } 2>/dev/null; then`,
    '    rm -f "$crawl_exit_tmp" 2>/dev/null',
    `    echo "::warning::${slug}: could not record the crawl exit for the delivery gate; the finalizer will treat this member as unknown"`,
    '  fi',
    'fi',
  ];
}
// The detached worker's stdout IS the member log (`$state_dir/<slug>.log`,
// the launcher's redirect target). The per-crawler reporter quotes it through
// `github-issue-creator.mjs --log-excerpt-file`, so a `Crawler Failure: Run
// <slug>` issue names the failing step's error instead of only linking a run
// the fixer cannot read (issue 11553: closed as `no-root-cause`).
export const MEMBER_LOG_FILE_ENV = 'CRAWLER_MEMBER_LOG_FILE';
const ISSUE_CREATOR_INVOCATION = 'node scripts/lib/github-issue-creator.mjs';
// A reporter that does not call the creator (test fixtures) is left as is;
// tests/crawler-failure-report-excerpt.test.ts pins that every committed
// group workflow reporter carries the flag.
export function withMemberLogExcerpt(run, logFileExpression = `\${${MEMBER_LOG_FILE_ENV}:-}`) {
  return String(run || '')
    .split(ISSUE_CREATOR_INVOCATION)
    .join(`${ISSUE_CREATOR_INVOCATION} --log-excerpt-file "${logFileExpression}" --require-persisted`);
}
// Fires the per-crawler failure reporter. Any non-zero housekeeping or commit
// exit still reports EXCEPT the five systemic classes, which are not
// per-crawler signals.
const PER_CRAWLER_REPORT_CONDITION = 'if (( (crawler_exit != 0 && crawler_exit != 143) || housekeeping_exit != 0 || (git_commit_exit != 0'
  + ` && git_commit_exit != 42 && git_commit_exit != ${GROUP_SHARED_PRECONDITION_EXIT}`
  + ` && git_commit_exit != ${GLOBAL_LEASE_BUSY_EXIT} && git_commit_exit != ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT}`
  + ` && git_commit_exit != ${RUNNER_SHUTDOWN_EXIT}) )); then`;

/**
 * Run a crawler failure reporter as an observable shell operation.
 *
 * The grouped workflow deliberately runs with `set +e`: the crawler and the
 * report must both be attempted so one member cannot hide its own diagnosis.
 * That also means the issue creator's exit code is otherwise easy to lose.
 * Keep it in `report_exit`, emit an Actions error, and let the caller include
 * it in the member verdict.
 */
export function reportCrawlerAlert({ slug, run, indent = 0 } = {}) {
  if (typeof slug !== 'string' || slug.length === 0) throw new TypeError('crawler slug is required');
  if (typeof run !== 'string' || run.trim().length === 0) throw new TypeError('failure reporter command is required');
  const pad = ' '.repeat(indent);
  return [
    indentBlock(run.trimEnd(), indent),
    `${pad}report_exit=$?; [ "$report_exit" -eq 0 ] || echo "::error::alert reporter failed ${slug}"`,
  ];
}

function buildTokenBoundCommitRetryRun({ command, label, nonRetryableFailureLines, receiptRepairCommand } = {}) {
  if (typeof command !== 'string' || command.length === 0) throw new TypeError('token-bound commit command is required');
  if (typeof label !== 'string' || label.length === 0) throw new TypeError('token-bound commit label is required');
  if (receiptRepairCommand !== undefined && (typeof receiptRepairCommand !== 'string' || receiptRepairCommand.length === 0)) {
    throw new TypeError('receipt repair command must be a non-empty string when provided');
  }
  const commandLines = command.split('\n').map((line) => `  ${line}`);
  const failureLines = nonRetryableFailureLines ?? [
    `  echo "::error::${label} failed (exit $git_commit_exit); token-bound output was not published"`,
    `  echo "❌ ${label} failed (exit $git_commit_exit)" >> "$GITHUB_STEP_SUMMARY"`,
  ];
  const receiptRepairLines = receiptRepairCommand === undefined ? [] : [
    `  if [ "$git_commit_exit" -eq ${RECEIPT_FAILURE_EXIT} ] && ${receiptRepairCommand}; then exit 0; fi`,
  ];
  return [
    'set +e',
    'commit_attempt=1',
    `commit_max_attempts=${TOKEN_BOUND_COMMIT_RETRY_ATTEMPTS}`,
    'while true; do',
    ...commandLines,
    '  git_commit_exit=$?',
    '  if [ "$git_commit_exit" -eq 0 ]; then',
    '    exit 0',
    '  fi',
    ...receiptRepairLines,
    `  if [ "$git_commit_exit" -ne 42 ] && [ "$git_commit_exit" -ne ${GLOBAL_LEASE_BUSY_EXIT} ] && [ "$git_commit_exit" -ne ${RECEIPT_FAILURE_EXIT} ]; then`,
    ...failureLines,
    '    exit "$git_commit_exit"',
    '  fi',
    '  if [ "$commit_attempt" -ge "$commit_max_attempts" ]; then',
    `    echo "::error::${label}: same-generation retry budget exhausted after $commit_attempt/$commit_max_attempts attempts (exit $git_commit_exit)"`,
    `    echo "❌ ${label}: same-generation retry budget exhausted (exit $git_commit_exit); group remains failed" >> "$GITHUB_STEP_SUMMARY"`,
    '    exit "$git_commit_exit"',
    '  fi',
    `  retry_delay=$((commit_attempt * ${TOKEN_BOUND_COMMIT_RETRY_DELAY_SECONDS}))`,
    `  echo "::warning::${label}: retryable commit exit $git_commit_exit; retrying the same generation in $retry_delay seconds (attempt $commit_attempt/$commit_max_attempts)"`,
    `  echo "⚠️ ${label}: retrying the same generation after exit $git_commit_exit in $retry_delay seconds" >> "$GITHUB_STEP_SUMMARY"`,
    '  sleep "$retry_delay"',
    '  commit_attempt=$((commit_attempt + 1))',
    'done',
  ].join('\n');
}

export function crawlerGroupBatchCommitRun(groupIndex) {
  const group = String(groupIndex).padStart(2, '0');
  return buildTokenBoundCommitRetryRun({
    command: `bash scripts/lib/git-commit-data.sh --group-batch "Auto-update crawler group ${group} jobs"`,
    label: 'group commit',
    receiptRepairCommand: `bash scripts/lib/git-commit-data.sh --group-receipt-repair "Repair crawler group ${group} delivery receipts"`,
  });
}

function globalLeaseBusyNotice(slug, { propagate = false } = {}) {
  return [
    `if [ "$crawler_exit" -eq 0 ] && [ "$git_commit_exit" -eq ${GLOBAL_LEASE_BUSY_EXIT} ]; then`,
    `  echo "::warning::${slug}: global data-pipeline lease is busy (exit ${GLOBAL_LEASE_BUSY_EXIT}); this writer staged nothing and will be retried by the next scheduled cycle — no per-crawler issue filed (systemic class)."`,
    `  echo "⚠️ ${slug}: global data-pipeline lease busy (exit ${GLOBAL_LEASE_BUSY_EXIT}) — no data staged, no per-crawler issue filed" >> "\${GITHUB_STEP_SUMMARY:-/dev/null}"`,
    ...(propagate ? [`  exit ${GLOBAL_LEASE_BUSY_EXIT}`] : []),
    'fi',
  ];
}

/**
 * Error annotation + step-summary breadcrumb emitted in place of the
 * suppressed per-crawler issue. `propagate` re-exits with the same code so the
 * TIMED variant's outer phase (which only sees `target_exit`) can tell this
 * class apart from a generic failure; the untimed variant also propagates the
 * code so its detached terminal status preserves the systemic class instead
 * of collapsing it to a generic success/failure code.
 */
function sharedPreconditionNotice(slug, { propagate = false } = {}) {
  return [
    `if [ "$crawler_exit" -eq 0 ] && [ "$git_commit_exit" -eq ${GROUP_SHARED_PRECONDITION_EXIT} ]; then`,
    `  echo "::error::${slug}: crawl OK but the crawler group's shared deferred-commit precondition failed (exit ${GROUP_SHARED_PRECONDITION_EXIT}). Group-wide fault, identical for every sibling — step stays red, no per-crawler issue filed (systemic class)."`,
    // `:-/dev/null`: il preambolo di questi body e' `set -uo pipefail`, e sotto
    // `set -u` un `$GITHUB_STEP_SUMMARY` non definito e' un errore FATALE che
    // uccide la shell prima della riga successiva — anche con `set +e`, che non
    // copre gli unbound. Fuori da Actions (test, `bash -c` a mano) la variabile
    // non c'e': senza il default questo ramo non arriverebbe mai al suo `exit`.
    `  echo "❌ ${slug}: shared group precondition failure (exit ${GROUP_SHARED_PRECONDITION_EXIT}) — crawl was fine, no per-crawler issue filed" >> "\${GITHUB_STEP_SUMMARY:-/dev/null}"`,
    ...(propagate ? [`  exit ${GROUP_SHARED_PRECONDITION_EXIT}`] : []),
    'fi',
  ];
}

/**
 * Exit 143 is the runner/host SIGTERM convention, not an individual crawler
 * diagnosis. Keep the breadcrumb visible and optionally propagate the code to
 * the timeout wrapper or detached launcher so the terminal aggregate preserves
 * the systemic status while the per-crawler failure reporter stays suppressed.
 */
function runnerShutdownNotice(slug, { propagate = false } = {}) {
  return [
    `if [ "$crawler_exit" -eq ${RUNNER_SHUTDOWN_EXIT} ] || [ "$git_commit_exit" -eq ${RUNNER_SHUTDOWN_EXIT} ]; then`,
    `  echo "::warning::${slug}: runner shutdown interrupted the crawler (exit ${RUNNER_SHUTDOWN_EXIT}); no per-crawler issue filed (systemic class)."`,
    `  echo "⚠️ ${slug}: runner shutdown (exit ${RUNNER_SHUTDOWN_EXIT}) — no per-crawler issue filed" >> "\${GITHUB_STEP_SUMMARY:-/dev/null}"`,
    ...(propagate ? [`  exit ${RUNNER_SHUTDOWN_EXIT}`] : []),
    'fi',
  ];
}

/**
 * Build the isolated work phase for a crawler with an explicit wall timeout.
 *
 * The timeout must cover more than the network fetch: housekeeping and the
 * serialized commit can also block a detached crawler indefinitely. Failure
 * reporting deliberately remains outside this phase so a timeout is still
 * observable and the target exits non-zero without committing partial data.
 */
function buildTimedCrawlerShellBody(crawler, timeoutMinutes, { compact = false, tight = false } = {}) {
  const outer = [...CRAWLER_SHELL_PREAMBLE];
  const work = [...CRAWLER_SHELL_PREAMBLE];
  const compactOutput = compact || tight;

  if (!compactOutput) work.push(`# ---- ${crawler.slug}: run crawler (bounded work phase) ----`);
  work.push(crawler.runStep.run.trimEnd());
  work.push('crawler_exit=$?');
  work.push(...recordMemberCrawlExitLines(crawler.slug, '$crawler_exit'));
  work.push('git_commit_exit=0');
  work.push('housekeeping_exit=0');
  work.push('');

  for (const step of crawler.postSteps) {
    if (step.if === 'failure()') continue;
    const isCommitStep = /git-commit-data\.sh/.test(step.run || '');
    if (!compactOutput) work.push(`# ---- ${crawler.slug}: ${step.name} (only if crawler succeeded) ----`);
    work.push('if [ "$crawler_exit" -eq 0 ] && [ "$housekeeping_exit" -eq 0 ]; then');
    if (isCommitStep) {
      work.push(indentBlock(`CRAWLER_GROUP_DEFER_COMMIT=1 flock /tmp/crawler-group-git.lock -c ${shellQuote(step.run.trimEnd())}`, 2));
      work.push(indentBlock('git_commit_exit=$?', 2));
    } else {
      work.push(indentBlock(`(${step.run.trimEnd()})`, 2));
      work.push(indentBlock('housekeeping_exit=$?', 2));
    }
    work.push('fi');
    work.push('');
  }

  work.push('if [ "$crawler_exit" -eq 0 ] && [ "$git_commit_exit" -eq 42 ]; then');
  work.push(`  echo "::warning::${crawler.slug}: crawl OK but push lost the ref race after all retries (contention). Cycle lost, self-heals next scheduled run — no issue filed (systemic class)."`);
  work.push(`  echo "⚠️ ${crawler.slug}: push contention loss (exit 42) — crawl was fine, no issue filed" >> "$GITHUB_STEP_SUMMARY"`);
  work.push('  exit 0');
  work.push('fi');
  work.push(...globalLeaseBusyNotice(crawler.slug, { propagate: true }));
  work.push(...sharedPreconditionNotice(crawler.slug, { propagate: true }));
  work.push(...runnerShutdownNotice(crawler.slug, { propagate: true }));
  work.push(`(( git_commit_exit == ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT} )) && exit ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT}`);
  work.push(`if [ "$crawler_exit" -eq ${TARGET_TIMEOUT_EXIT} ] || [ "$git_commit_exit" -eq ${TARGET_TIMEOUT_EXIT} ]; then`);
  work.push(`  echo "::error::${crawler.slug}: nested timeout reached the target deadline (exit ${TARGET_TIMEOUT_EXIT}); preserving timeout classification"`);
  work.push(`  exit ${TARGET_TIMEOUT_EXIT}`);
  work.push('fi');
  work.push(`if { [ "$crawler_exit" -ne 0 ] && [ "$crawler_exit" -ne ${RUNNER_SHUTDOWN_EXIT} ]; } || [ "$housekeeping_exit" -ne 0 ] || { [ "$git_commit_exit" -ne 0 ] && [ "$git_commit_exit" -ne ${GLOBAL_LEASE_BUSY_EXIT} ] && [ "$git_commit_exit" -ne ${RUNNER_SHUTDOWN_EXIT} ]; }; then`);
  work.push('  exit 1');
  work.push('fi');
  work.push('exit 0');

  // Keep the explicit target budget visible even in compact output. It is a
  // contract marker for bounded crawlers, not decorative phase commentary.
  outer.push(`# ---- ${crawler.slug}: ${timeoutMinutes} minute target wall timeout ----`);
  if (!compactOutput) outer.push('# shellcheck disable=SC2016');
  outer.push(
    `timeout --signal=TERM --kill-after=30s ${timeoutMinutes}m bash -c ${shellQuote(
      (tight ? work.filter((line) => line !== '') : work).join('\n'),
    )}`,
  );
  outer.push('target_exit=$?');
  // The deadline killed the work phase before it recorded the crawl exit:
  // the crawl itself never finished, so it counts as a failed crawl (124).
  // A file already present means the crawl had finished (0 = crawl fine, the
  // commit is what overran): keep it, that is a delivery loss, not a crawl one.
  outer.push(`if [ "$target_exit" -eq ${TARGET_TIMEOUT_EXIT} ] && [ -n "\${${MEMBER_CRAWL_EXIT_FILE_ENV}:-}" ] && [ ! -e "\${${MEMBER_CRAWL_EXIT_FILE_ENV}}" ]; then`);
  outer.push(...recordMemberCrawlExitLines(crawler.slug, '$target_exit').map((line) => `  ${line}`));
  outer.push('fi');
  outer.push('if [ "$target_exit" -eq 124 ]; then');
  outer.push(`  echo "::error::${crawler.slug}: target exceeded ${timeoutMinutes} minute wall timeout"`);
  outer.push(`  if [ -n "${'$'}{GITHUB_STEP_SUMMARY:-}" ]; then echo "❌ ${crawler.slug}: target timed out after ${timeoutMinutes} minutes" >> "$GITHUB_STEP_SUMMARY"; fi`);
  outer.push('fi');
  outer.push('');

  for (const step of crawler.postSteps) {
    if (step.if !== 'failure()') continue;
    const crawlerWorkflowId = `Run ${crawler.slug}`;
    const literalizedRun = withMemberLogExcerpt(
      step.run
        .split('${{ github.workflow }}')
        .join(crawlerWorkflowId),
    );
    const timeoutAwareRun = literalizedRun.replace(
      '"## Crawler fallito',
      '"## Crawler fallito${crawler_failure_timeout_detail}',
    );
    // Keep this phase boundary visible in compact artifacts too: the corpus
    // contract checks that failure reporting remains outside the target wall
    // timeout, even when comments are otherwise stripped to fit the budget.
    outer.push(`# ---- ${crawler.slug}: ${step.name} (outside timeout, only on target failure) ----`);
    outer.push("crawler_failure_timeout_detail=''");
    outer.push('if [ "$target_exit" -eq 124 ]; then');
    outer.push(`  crawler_failure_timeout_detail=${shellQuote(`\n**Causa:** timeout del target dopo ${timeoutMinutes} minuti (exit 124).`)}`);
    outer.push('fi');
    // `-ne 43`/`-ne 44`/`-ne 45`/`-ne 143`: the work phase re-exits the systemic
    // outcomes verbatim so this gate can drop the per-crawler report.
    // The final gate
    // still fails for real errors, but treats a lease convoy as a retryable
    // scheduling outcome.
    outer.push(`if [ "$target_exit" -ne 0 ] && [ "$target_exit" -ne ${GROUP_SHARED_PRECONDITION_EXIT} ] && [ "$target_exit" -ne ${GLOBAL_LEASE_BUSY_EXIT} ] && [ "$target_exit" -ne ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT} ] && [ "$target_exit" -ne ${RUNNER_SHUTDOWN_EXIT} ]; then`);
    outer.push(...reportCrawlerAlert({ slug: crawler.slug, run: timeoutAwareRun, indent: 2 }));
    outer.push('fi');
    outer.push('');
  }

  outer.push(`if [ "$target_exit" -eq ${RUNNER_SHUTDOWN_EXIT} ]; then`);
  outer.push(`  exit ${RUNNER_SHUTDOWN_EXIT}`);
  outer.push('fi');
  outer.push(`if [ "$target_exit" -eq ${TARGET_TIMEOUT_EXIT} ]; then`);
  outer.push(`  exit ${TARGET_TIMEOUT_EXIT}`);
  outer.push('fi');
  outer.push(`(( target_exit == ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT} )) && exit ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT}`);
  outer.push(`if [ "$target_exit" -ne 0 ] && [ "$target_exit" -ne ${GLOBAL_LEASE_BUSY_EXIT} ] && [ "$target_exit" -ne ${RUNNER_SHUTDOWN_EXIT} ]; then`);
  outer.push('  exit 1');
  outer.push('fi');
  // A timed report only runs after target_exit is already non-zero. Preserve
  // that original status (especially 124) after annotating a reporter error;
  // changing it to a generic report status would erase the timeout diagnosis.
  outer.push('exit 0');
  return (tight ? outer.filter((line) => line !== '') : outer).join('\n');
}

/**
 * Build the single inline shell script for one crawler's launcher:
 * run -> [if success: housekeeping -> commit+push (flock-serialized)] ->
 * [if failure: failure report], using each step's ORIGINAL `run:` body
 * verbatim. The success/failure gating mirrors GitHub Actions' own default
 * step semantics from the original per-crawler workflows (a failing "Run"
 * step with no `continue-on-error` halts subsequent ungated steps; only the
 * `if: failure()`-gated report step still runs).
 *
 * COMMIT-FAILURE VISIBILITY (post-#3701 fix): in every original individual
 * workflow, "Commit and push" had NO `continue-on-error` / `|| true` — a
 * failed commit/push (network blip, push-retry exhaustion, prune-abort; see
 * scripts/lib/git-commit-data.sh's own `exit 1` paths) failed the whole job,
 * which both surfaced as a visibly-red workflow run AND satisfied the
 * `if: failure()` guard on "Report failure to GitHub Issues". The flock
 * wrapper this generator adds (HAZARD FIX 2 below) used `|| true` on the
 * whole commit invocation, which — combined with `crawler_exit` being
 * captured only from the CRAWL step, before the commit step ever runs —
 * silently discarded the commit's exit code entirely: a crawler could scrape
 * successfully, fail to commit/push, and still report full success with no
 * failure issue and no data persisted. `set -uo pipefail` plus an explicit
 * `set +e` (see below) is used deliberately for this whole script, so a bare
 * non-zero exit from the flock command would NOT abort the script anyway —
 * the `|| true` was never load-bearing for that, and has been REMOVED: the
 * commit invocation's own exit code is now captured directly into
 * `git_commit_exit` via `$?` on the line immediately after it runs (an
 * `|| true` on that same line would make `$?` always read as 0 — the exit
 * code of the `true`, not of `flock` — so removing it is required for the
 * capture to work, not just cosmetic). With `set +e` explicitly cancelling
 * GitHub Actions' own `bash -e {0}` default, nothing aborts the script early
 * even without `|| true`. `git_commit_exit` is then
 * treated as equally significant as `crawler_exit` for both the
 * failure-report gate and the launcher's own final exit code.
 */
export function buildCrawlerShellBody(crawler, { compact = false, tight = false } = {}) {
  const targetTimeoutMinutes = validateTargetTimeoutMinutes(crawler);
  if (targetTimeoutMinutes != null) {
    return buildTimedCrawlerShellBody(crawler, targetTimeoutMinutes, { compact, tight });
  }
  const lines = [];
  lines.push('set -uo pipefail');
  // GitHub Actions invokes `run:` steps as `bash -e {0}` by default (errexit
  // ON) — confirmed from a real run's `shell: /usr/bin/bash -e {0}` log line.
  // Without this explicit `set +e`, the FIRST non-zero exit anywhere below
  // (e.g. the crawler's own `run:` command failing) aborts this whole
  // composite script immediately: `crawler_exit=$?` is never reached, the
  // failure-report `if` block never runs, and no GitHub Issue gets created.
  // This was the root cause of zero "Crawler Failure" issues being filed
  // despite ~160 real crawler failures overnight post-#3701 — every failing
  // crawler killed its own launcher script before the report gate.
  lines.push('set +e');
  lines.push('');
  if (!compact) lines.push(`# ---- ${crawler.slug}: run crawler (verbatim from original workflow) ----`);
  lines.push(crawler.runStep.run.trimEnd());
  lines.push(`crawler_exit=$?`);
  lines.push(...recordMemberCrawlExitLines(crawler.slug, '$crawler_exit'));
  // Default to 0 (no commit attempted / not yet run): if the crawl step
  // fails, the commit step below is skipped entirely (matching original
  // per-crawler behavior), so there is no commit failure to report in that
  // case — only the crawl failure. This variable is only ever overwritten
  // with a real exit code when the commit step actually executes. A separate
  // housekeeping status prevents a failed cleanup from reaching the commit
  // step with a green crawl status.
  lines.push('git_commit_exit=0');
  lines.push('housekeeping_exit=0');
  lines.push('report_exit=0');
  lines.push('');

  for (const step of crawler.postSteps) {
    const isFailureReport = step.if === 'failure()';
    // Detect by invocation, not just by the literal step name: across the
    // real 581-crawler corpus this step is named either "Commit and push"
    // or "Commit updated data" (e.g. avaloq, livingcircle) — both invoke
    // scripts/lib/git-commit-data.sh and both need the same exit-code
    // capture, so match on the actual command rather than one hardcoded
    // name (a name-only check silently misses the "Commit updated data"
    // variant and reintroduces the exact same swallowed-failure bug under
    // a different step label).
    const isCommitStep = /git-commit-data\.sh/.test(step.run || '');

    if (isFailureReport) {
      // HAZARD FIX 3: `${{ github.workflow }}` used to be unique per crawler
      // (one crawler = one workflow), and scripts/lib/github-issue-creator.mjs
      // keys its title-based dedup + consecutive-failure escalation gate on
      // that value; scripts/ci/close-recovered-failure-issues.mjs later
      // parses it back out of the issue title to look up the workflow's
      // recovery status. Post-consolidation `${{ github.workflow }}` resolves
      // to the shared GROUP's name for every crawler in that group — left
      // as-is, it would collapse all ~25 crawlers' failure issues/dedup/gate
      // into one shared bucket per group, and no longer identify which
      // crawler broke. Substitute the runtime expression with a literal,
      // per-crawler-unique identifier baked in at generation time: the exact
      // result step name (`Run <slug>`) also used as this step's `name:`
      // in the generated YAML, so close-recovered-failure-issues.mjs can
      // resolve it back to a real, lookup-able step via the Jobs API.
      //
      // Gate on EITHER crawler_exit OR git_commit_exit being non-zero: a
      // crawler that scraped fine but failed to commit/push is just as much
      // a failure needing a report as one that failed to scrape (see
      // COMMIT-FAILURE VISIBILITY note above buildCrawlerShellBody).
      const crawlerWorkflowId = `Run ${crawler.slug}`;
      const literalizedRun = withMemberLogExcerpt(
        step.run
          .split('${{ github.workflow }}')
          .join(crawlerWorkflowId),
      );
      if (!compact) {
        lines.push(`# ---- ${crawler.slug}: ${step.name} (verbatim except github.workflow -> literal per-crawler id, only on crawler OR commit failure) ----`);
      }
      // PUSH-CONTENTION CLASS (exit 42 from git-commit-data.sh): the crawl
      // succeeded and only the ref race was lost after every retry. That is a
      // SYSTEMIC condition (a burst of concurrent groups), not a per-crawler
      // signal: opening ~1 issue per losing crawler flooded the backlog with
      // ~150 identical crawler-transient breadcrumbs on 2026-07-10. Skip the
      // per-crawler issue for this class — the lost cycle self-heals at the
      // next scheduled run and PERSISTENT loss still surfaces via the
      // crawler-health staleness monitor. Any other non-zero exit keeps the
      // original reporting behavior.
      // GROUP-SHARED PRECONDITION CLASS (exit 43): same remedy, different
      // reason — see GROUP_SHARED_PRECONDITION_EXIT at the top of this file.
      // RUNNER SHUTDOWN CLASS (exit 143): the hosted runner terminated the
      // worker wave; it is systemic and must not create one issue per sibling.
      lines.push(PER_CRAWLER_REPORT_CONDITION);
      lines.push(...reportCrawlerAlert({ slug: crawler.slug, run: literalizedRun, indent: 2 }));
      lines.push('fi');
      lines.push('if [ "$crawler_exit" -eq 0 ] && [ "$git_commit_exit" -eq 42 ]; then');
      lines.push(`  echo "::warning::${crawler.slug}: crawl OK but push lost the ref race after all retries (contention). Cycle lost, self-heals next scheduled run — no issue filed (systemic class)."`);
      lines.push(`  echo "⚠️ ${crawler.slug}: push contention loss (exit 42) — crawl was fine, no issue filed" >> "$GITHUB_STEP_SUMMARY"`);
      lines.push('fi');
      lines.push(...globalLeaseBusyNotice(crawler.slug));
      lines.push(...sharedPreconditionNotice(crawler.slug, { propagate: true }));
      lines.push(...runnerShutdownNotice(crawler.slug, { propagate: true }));
      lines.push('');
      continue;
    }

    // IMPORTANT: in every original individual workflow, the "Run ..." step
    // had NO `continue-on-error` and Housekeeping/Commit-and-push had NO
    // `if:` guard — GitHub Actions' default behavior is that a failing step
    // halts all subsequent steps except those gated with `if: failure()` /
    // `if: always()`. So in the original architecture, Housekeeping and
    // Commit-and-push do NOT run if the crawler script itself fails (only
    // "Report failure", which has `if: failure()`, still runs). A cleanup
    // failure must stop the commit too: otherwise the crawler can publish a
    // slice whose 60-day retirement pass never completed. We keep the shell
    // alive long enough to run the failure reporter, but carry both statuses
    // explicitly.
    if (!compact) lines.push(`# ---- ${crawler.slug}: ${step.name} (verbatim, only if crawler succeeded) ----`);
    lines.push('if [ "$crawler_exit" -eq 0 ] && [ "$housekeeping_exit" -eq 0 ]; then');

    if (isCommitStep) {
      // HAZARD FIX 2: serialize the local git index mutation across
      // concurrent crawler processes sharing this job's working copy.
      // Only the commit+push moment is serialized (seconds), not the
      // crawl itself. See file header for rationale.
      //
      // NOTE: no `|| true` here. `$?` must be captured from the `flock`
      // invocation ITSELF on the very next line — appending `|| true` to
      // this line would make `$?` always read as 0 (the exit code of the
      // `true` that just ran), silently re-swallowing the failure one line
      // later than before. This script explicitly runs `set +e` (see top),
      // so a non-zero exit here does not abort the rest of the body; the
      // `git_commit_exit=$?` capture on the next line is what makes the
      // failure-report gate and this step's final `exit` (below) see it.
      lines.push(
        indentBlock(`CRAWLER_GROUP_DEFER_COMMIT=1 flock /tmp/crawler-group-git.lock -c ${shellQuote(step.run.trimEnd())}`, 2),
      );
      lines.push(indentBlock('git_commit_exit=$?', 2));
    } else {
      // Do not swallow housekeeping failures: a stale slice must never be
      // committed after the retirement pass failed or was interrupted.
      lines.push(indentBlock(`(${step.run.trimEnd()})`, 2));
      lines.push(indentBlock('housekeeping_exit=$?', 2));
    }
    lines.push('fi');
    lines.push('');
  }

  // Fail this launcher process (and therefore its result step). The result
  // step is deliberately `continue-on-error` at the group level, so later
  // siblings are still launched and waited independently; the final aggregate
  // gate turns the whole group red only after all members have reported.
  // This non-zero exit is also what a future consumer of this script's own
  // exit status observes if EITHER
  // the crawl, housekeeping, OR commit/push failed.
  // Contention loss (42) with a successful crawl does NOT fail the step: the
  // job conclusion is what close-recovered-failure-issues.mjs keys recovery
  // on, and one race loser turning the whole 26-crawler group red both
  // blocked the sweep from draining every sibling's recovered issue and made
  // real failures indistinguishable from herd noise. Real crawl/housekeeping/commit
  // failures (any other non-zero) still fail the step as before.
  lines.push(`(( git_commit_exit == ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT} )) && exit ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT}`);
  lines.push(`if (( (crawler_exit != 0 && crawler_exit != ${RUNNER_SHUTDOWN_EXIT}) || housekeeping_exit != 0 || (git_commit_exit != 0 && git_commit_exit != 42 && git_commit_exit != ${GLOBAL_LEASE_BUSY_EXIT} && git_commit_exit != ${RUNNER_SHUTDOWN_EXIT}) )) || (( report_exit != 0 )); then`);
  lines.push('  exit 1');
  lines.push('fi');
  lines.push('exit 0');
  return tight ? lines.filter((line) => line !== '').join('\n') : lines.join('\n');
}

function shellQuote(s) {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Byte budget for EVERY generated workflow file (site group, site logic,
 * portable corpus copy).
 *
 * GitHub refuses a workflow file above a size limit it does not document in a
 * stable place; the measure of 04-10 puts it between 508,926 bytes (largest
 * file still valid, corpus group 12) and 512,281 (group 14, invalid), i.e.
 * 512,000. Over it the file is not a workflow at all: every push creates a
 * failed run named after its path («This run likely failed because of a
 * workflow file issue») and dispatch stops working — groups 06 and 14 of the
 * corpus after the cr-04b lockstep (04-10 04:30Z). 480,000 keeps ~6% headroom
 * so one more per-member line across a 29-member group cannot cross the line
 * unnoticed; the generator refuses to render past it.
 */
export const GITHUB_WORKFLOW_SIZE_LIMIT_BYTES = 512_000;
export const GENERATED_WORKFLOW_SIZE_BUDGET_BYTES = 480_000;

/** Returns `[{ file, bytes, over }]` for every entry above the budget. */
export function workflowSizeBudgetViolations(entries, budget = GENERATED_WORKFLOW_SIZE_BUDGET_BYTES) {
  return entries
    .map(({ file, content }) => ({ file, bytes: Buffer.byteLength(content, 'utf8') }))
    .filter(({ bytes }) => bytes > budget)
    .map(({ file, bytes }) => ({ file, bytes, over: bytes - budget }));
}

export function formatWorkflowSizeBudgetViolation({ file, bytes, over }, budget = GENERATED_WORKFLOW_SIZE_BUDGET_BYTES) {
  return `${file}: ${bytes} bytes, ${over} over the ${budget}-byte budget `
    + `(GitHub rejects workflow files above ~${GITHUB_WORKFLOW_SIZE_LIMIT_BYTES})`;
}

function assertWorkflowSizeBudget(entries) {
  const violations = workflowSizeBudgetViolations(entries);
  if (violations.length === 0) return;
  throw new Error([
    'Generated crawler workflows exceed the size budget; shrink the per-member unrolled shell instead of raising the budget:',
    ...violations.map((violation) => `  ${formatWorkflowSizeBudgetViolation(violation)}`),
  ].join('\n'));
}

function isCrawlerLaunchStep(step) {
  return typeof step?.id === 'string' && step.id.startsWith('crawler-launch-');
}

/**
 * Start one crawler without relying on an undocumented Actions step key.
 *
 * GitHub terminates a foreground step only after its `run:` command exits, so
 * the launcher writes the crawler body to a private script, detaches a new
 * session, and returns immediately. The detached wrapper records the exact
 * exit code atomically; the matching result step below turns that code back
 * into a normal Actions step conclusion and streams the saved log. The wrapper
 * acquires one of the group's bounded slots before it starts the crawler body,
 * so a burst cannot exhaust the hosted runner.
 */
/**
 * The detached worker and launcher are identical for every member of a group:
 * only the slug, the state directory and a handful of per-member constants
 * differ. Emitting them once per workflow (this function) and passing the
 * constants through `CRAWLER_LAUNCH_*` variables keeps the file from growing
 * by ~4 KB per member, which is what pushed the largest groups to within 3 KB
 * of the 480 KB budget. The per-member launch step is therefore only the
 * crawler body plus a few lines that start `launcher.sh`.
 */
export const CRAWLER_LAUNCH_ENV = Object.freeze({
  dir: 'CRAWLER_LAUNCH_DIR',
  slug: 'CRAWLER_LAUNCH_SLUG',
  minutes: 'CRAWLER_LAUNCH_MINUTES',
  parallel: 'CRAWLER_LAUNCH_PARALLEL',
  relaySlot: 'CRAWLER_LAUNCH_RELAY_SLOT',
  watchdogFile: 'CRAWLER_LAUNCH_WATCHDOG_FILE',
  crawlExit: 'CRAWLER_LAUNCH_CRAWL_EXIT',
});

function buildSharedCrawlerWorkerScript() {
  const e = CRAWLER_LAUNCH_ENV;
  return [
    'set +e',
    `d="$${e.dir}"`,
    `s="$${e.slug}"`,
    'script_path="$d/$s.sh"',
    'worker_status_file="$d/$s.worker.status"',
    'worker_status_tmp="$d/$s.worker.status.tmp.$$"',
    'started_file="$d/$s.started"',
    `if [ -n "\${${e.crawlExit}:-}" ]; then`,
    `  export ${MEMBER_CRAWL_EXIT_FILE_ENV}="$d/$${e.crawlExit}"`,
    'else',
    `  unset ${MEMBER_CRAWL_EXIT_FILE_ENV}`,
    'fi',
    `export ${MEMBER_LOG_FILE_ENV}="$d/$s.log"`,
    ': > "$started_file"',
    'bash "$script_path"',
    'crawler_exit=$?',
    'printf \'%s\\n\' "$crawler_exit" > "$worker_status_tmp"',
    'mv -f "$worker_status_tmp" "$worker_status_file"',
    'exit "$crawler_exit"',
  ].join('\n');
}

function buildSharedCrawlerLauncherScript() {
  const e = CRAWLER_LAUNCH_ENV;
  const timeoutRaceClassifier = [
    'classifyCrawlerTimeoutRace() {',
    `  if [ "$1" = ${TARGET_TIMEOUT_EXIT} ] || [ "$1" = ${WATCHDOG_KILL_EXIT} ]; then`,
    '    printf \'%s\\n\' "$1"',
    '  elif [ -s "$worker_status_file" ]; then',
    '    worker_status="$(cat "$worker_status_file" 2>/dev/null || true)"',
    '    if [[ "$worker_status" =~ ^[0-9]+$ ]]; then printf \'%s\\n\' "$worker_status"; else printf \'%s\\n\' 1; fi',
    '  elif [ -e "$started_file" ]; then',
    `    printf '%s\\n' ${RUNNER_SHUTDOWN_EXIT}`,
    '  elif [ "$1" = 0 ]; then',
    '    printf \'%s\\n\' 1',
    '  else',
    `    if [[ "$1" =~ ^[0-9]+$ ]]; then printf '%s\\n' "$1"; else printf '%s\\n' ${RUNNER_SHUTDOWN_EXIT}; fi`,
    '  fi',
    '}',
  ].join('\n');
  // The worker and its timeout wrapper can finish together. Keep their writes
  // separate, then publish one terminal status with timeout taking precedence
  // over a late worker success.
  const terminalStatusResolver = [
    'resolveCrawlerTerminalStatus() {',
    '  local wrapper_exit="$1"',
    '  local worker_status=""',
    '  local terminal_exit=""',
    '  local watchdog_marker=1',
    '  [ -s "$worker_status_file" ] && worker_status="$(cat "$worker_status_file" 2>/dev/null || true)"',
    '  terminal_exit="$(classifyCrawlerTimeoutRace "$wrapper_exit")"',
    `  if { [ "$wrapper_exit" = ${TARGET_TIMEOUT_EXIT} ] || [ "$wrapper_exit" = ${WATCHDOG_KILL_EXIT} ]; } && { [ "$worker_status" = 1 ] || [ "$worker_status" = ${TARGET_TIMEOUT_EXIT} ]; }; then watchdog_marker=0; fi`,
    '  if [ "$watchdog_marker" -eq 1 ]; then',
    ...WATCHDOG_MARK_LINES.map((line) => `    ${line}`),
    '  fi',
    '  if ! { printf \'%s\\n\' "$terminal_exit" > "$status_tmp" && mv -f "$status_tmp" "$status_file"; } 2>/dev/null; then',
    '    echo "::error::could not publish the crawler terminal status" >&2',
    '    return 1',
    '  fi',
    '  printf \'%s\\n\' "$terminal_exit"',
    '}',
  ].join('\n');
  return [
    'set +e',
    `state_dir="$${e.dir}"`,
    `s="$${e.slug}"`,
    'worker_path="$state_dir/worker.sh"',
    'status_file="$state_dir/$s.status"',
    'status_tmp="$state_dir/$s.status.tmp.$$"',
    'worker_status_file="$state_dir/$s.worker.status"',
    'started_file="$state_dir/$s.started"',
    `watchdog_file="$state_dir/$${e.watchdogFile}"`,
    `worker_watchdog_max=${CRAWLER_WORKER_WATCHDOG_MAX_MINUTES}`,
    `worker_watchdog_minutes="\${CRAWLER_WORKER_TIMEOUT_MINUTES:-$${e.minutes}}"`,
    'if ! [[ "$worker_watchdog_minutes" =~ ^[1-9][0-9]*$ ]] || [ "$worker_watchdog_minutes" -gt "$worker_watchdog_max" ]; then',
    `  echo "Invalid CRAWLER_WORKER_TIMEOUT_MINUTES: $worker_watchdog_minutes (must be <= $worker_watchdog_max; default $${e.minutes})"`,
    `  worker_watchdog_minutes=$${e.minutes}`,
    'fi',
    timeoutRaceClassifier,
    terminalStatusResolver,
    '# A relay member takes a private one-process slot and starts as soon as it is',
    '# launched; its non-relay siblings use the group slot pool.',
    `if [ -n "\${${e.relaySlot}:-}" ]; then`,
    '  max_parallel=1',
    'else',
    `  max_parallel="\${CRAWLER_GROUP_MAX_PARALLEL:-$${e.parallel}}"`,
    'fi',
    'if ! [[ "$max_parallel" =~ ^[1-9][0-9]*$ ]]; then',
    '  echo "Invalid CRAWLER_GROUP_MAX_PARALLEL: $max_parallel"',
    '  terminal_exit="$(resolveCrawlerTerminalStatus 1)"',
    '  exit "$terminal_exit"',
    'fi',
    'if ! command -v timeout >/dev/null 2>&1; then',
    '  echo "::error::timeout command unavailable; refusing to run an unbounded crawler worker"',
    '  terminal_exit="$(resolveCrawlerTerminalStatus 127)"',
    '  exit "$terminal_exit"',
    'fi',
    'if ! command -v flock >/dev/null 2>&1; then',
    '  echo "flock is unavailable; running this crawler without the group semaphore"',
    '  timeout --signal=TERM --kill-after=30s "${worker_watchdog_minutes}m" bash "$worker_path"',
    '  flock_exit=$?',
    '  terminal_exit="$(resolveCrawlerTerminalStatus "$flock_exit")"',
    '  exit "$terminal_exit"',
    'fi',
    'while :; do',
    '  for slot_index in $(seq 1 "$max_parallel"); do',
    `    slot_path="$state_dir/slots/\${${e.relaySlot}:-slot-\${slot_index}.lock}"`,
    '    flock -n "$slot_path" timeout --signal=TERM --kill-after=30s "${worker_watchdog_minutes}m" bash "$worker_path"',
    '    flock_exit=$?',
    '    if [ "$flock_exit" -eq 0 ]; then',
    '      terminal_exit="$(resolveCrawlerTerminalStatus "$flock_exit")"',
    '      exit "$terminal_exit"',
    '    fi',
    '    if [ -s "$worker_status_file" ]; then',
    '      terminal_exit="$(resolveCrawlerTerminalStatus "$flock_exit")"',
    '      exit "$terminal_exit"',
    '    fi',
    '    if [ -e "$started_file" ]; then',
    '      # A worker that acquired a slot but disappeared before its atomic',
    '      # status write must not be retried or waited on for the full budget.',
    '      # Preserve the child status when available; 143 is the conventional',
    '      # fallback for a SIGTERM from the runner/host.',
    '      terminal_exit="$(resolveCrawlerTerminalStatus "$flock_exit")"',
    '      exit "$terminal_exit"',
    '    fi',
    '    if [ "$flock_exit" -ne 1 ]; then',
    '      terminal_exit="$(resolveCrawlerTerminalStatus "$flock_exit")"',
    '      exit "$terminal_exit"',
    '    fi',
    '  done',
    '  sleep 1',
    'done',
  ].join('\n');
}

/**
 * Body of the once-per-group step that installs the shared worker/launcher in
 * the group's state directory. Runs before the sentinel step, so a failure
 * here keeps every member launcher from starting (same rule as any other
 * shared-setup failure).
 */
export function buildCrawlerSharedLauncherShellBody(groupIndex) {
  const nn = String(groupIndex).padStart(2, '0');
  return [
    '# shellcheck disable=SC2016,SC1003',
    'set -euo pipefail',
    `state_dir="$RUNNER_TEMP/crawler-generation/group-${nn}"`,
    'mkdir -p "$state_dir/slots"',
    'rm -f "$state_dir/worker.sh" "$state_dir/launcher.sh"',
    `printf '%s\\n' ${shellQuote(buildSharedCrawlerWorkerScript())} > "$state_dir/worker.sh"`,
    `printf '%s\\n' ${shellQuote(buildSharedCrawlerLauncherScript())} > "$state_dir/launcher.sh"`,
    'validateGeneratedWorkerScript() { [ -s "$1" ] && bash -n "$1"; }',
    'validateGeneratedWorkerScript "$state_dir/worker.sh" || exit 1',
    'validateGeneratedWorkerScript "$state_dir/launcher.sh" || exit 1',
  ].join('\n');
}

export function buildCrawlerLaunchShellBody(crawler, groupIndex, { compact = false, tight = false } = {}) {
  const nn = String(groupIndex).padStart(2, '0');
  const slug = crawler.slug;
  const stateDir = `$RUNNER_TEMP/crawler-generation/group-${nn}`;
  const outerMemberPath = tight
    ? '$d/$s'
    : '$state_dir/' + slug;
  const outerStateDirPath = tight ? '$d' : '$state_dir';
  // A relay member must use its one-hour Google ID token soon after the auth
  // step minted it, so it never queues behind the group's shared slots: it
  // takes a private one-process slot and starts as soon as it is launched.
  // Launch order (and therefore the pinned member order) stays unchanged.
  const dedicatedSlot = SOURCE_RELAY_SLUG_SET.has(slug);
  const body = buildCrawlerShellBody(crawler, { compact, tight });
  const needsShellcheckUnicodeQuoteDisable = /[“”‘’]/u.test(body);
  // Keyed by the roster crawler id (JOBS_HOUSEKEEPING_SCOPE, the identity the
  // receipts carry), not by the slug: for the step-id overrides the two differ
  // and a slug-keyed file would read as `unknown`. See MEMBER_CRAWL_EXIT_FILE_ENV.
  const crawlerId = buildCrawlerStepEnv(crawler, '').JOBS_HOUSEKEEPING_SCOPE;
  const crawlExitFileName = memberCrawlExitFileName(crawlerId);
  const watchdogFileName = memberCrawlWatchdogFileName(crawlerId) ?? `${slug}.watchdog`;
  const e = CRAWLER_LAUNCH_ENV;
  return [
    ...(compact ? [] : ['# shellcheck disable=SC2016,SC1003']),
    'set -euo pipefail',
    ...(tight ? [`s=${shellQuote(slug)}`, `d="${stateDir}"`] : [`state_dir="${stateDir}"`]),
    `mkdir -p "${outerStateDirPath}/slots"`,
    `script_path="${outerMemberPath}.sh"`,
    `launcher_path="${outerStateDirPath}/launcher.sh"`,
    `log_path="${outerMemberPath}.log"`,
    `pid_path="${outerMemberPath}.pid"`,
    `status_path="${outerMemberPath}.status"`,
    `started_path="${outerMemberPath}.started"`,
    `watchdog_path="${outerStateDirPath}/${watchdogFileName}"`,
    'rm -f "$script_path" "$log_path" "$pid_path" "$status_path" "$started_path" "$watchdog_path"',
    // A leftover crawl-exit would be positive proof this launch never gave.
    ...(crawlExitFileName === null ? [] : [`rm -f "${outerStateDirPath}/${crawlExitFileName}"`]),
    ...(needsShellcheckUnicodeQuoteDisable ? ['# shellcheck disable=SC1112'] : []),
    `printf '%s\\n' ${shellQuote(body)} > "$script_path"`,
    // Member constants for the shared launcher/worker installed once per group
    // (buildCrawlerSharedLauncherShellBody).
    `export ${e.dir}="${outerStateDirPath}" ${e.slug}=${shellQuote(slug)}`,
    `export ${e.minutes}=${crawlerWorkerWatchdogMinutes(crawler)} ${e.parallel}=${crawlerGroupMaxParallel(groupIndex)}`,
    `export ${e.watchdogFile}=${shellQuote(watchdogFileName)}`,
    ...(crawlExitFileName === null ? [] : [`export ${e.crawlExit}=${shellQuote(crawlExitFileName)}`]),
    ...(dedicatedSlot ? [`export ${e.relaySlot}=${shellQuote(`relay-${slug}.lock`)}`] : []),
    'if command -v setsid >/dev/null 2>&1; then',
    '  env -u RUNNER_TRACKING_ID nohup setsid bash "$launcher_path" > "$log_path" 2>&1 < /dev/null &',
    'else',
    '  env -u RUNNER_TRACKING_ID nohup bash "$launcher_path" > "$log_path" 2>&1 < /dev/null &',
    'fi',
    'launcher_pid=$!',
    'printf \'%s\\n\' "$launcher_pid" > "$pid_path"',
  ].join('\n');
}

/**
 * Bound a detached worker before it can consume the whole group job. The
 * historical duration is deliberately used as a multiplier rather than a
 * fixed global cap: slow but healthy crawlers keep their measured headroom,
 * while a missing/hung worker still receives a terminal status well before
 * the 340-minute job ceiling. Explicit targetTimeoutMinutes gets a small
 * completion margin for its post-timeout failure reporter.
 */
export function crawlerWorkerWatchdogMinutes(crawler = {}) {
  const explicitTarget = Number(crawler.targetTimeoutMinutes);
  if (Number.isSafeInteger(explicitTarget) && explicitTarget > 0 && explicitTarget <= CRAWLER_TARGET_TIMEOUT_MAX_MINUTES) {
    return Math.min(CRAWLER_WORKER_WATCHDOG_MAX_MINUTES, explicitTarget + CRAWLER_WORKER_WATCHDOG_MARGIN_MINUTES);
  }
  const averageMinutes = Number(crawler.durationMs) / 60_000;
  const derived = Number.isFinite(averageMinutes) && averageMinutes > 0
    ? Math.ceil(averageMinutes * 3)
    : CRAWLER_WORKER_WATCHDOG_MAX_MINUTES;
  return Math.min(CRAWLER_WORKER_WATCHDOG_MAX_MINUTES, Math.max(30, derived));
}

/** Wait for one detached crawler and expose its real exit code to Actions. */
export function buildCrawlerResultShellBody(crawler, groupIndex, { compact = false } = {}) {
  const nn = String(groupIndex).padStart(2, '0');
  const slug = crawler.slug;
  const stateVar = compact ? 'd' : 'state_dir';
  const statusVar = compact ? 'f' : 'status_file';
  const pidFileVar = compact ? 'p' : 'pid_file';
  const logVar = compact ? 'l' : 'log_file';
  const launchVar = compact ? 'o' : 'launch_outcome';
  const deadlineVar = compact ? 'e' : 'deadline';
  const pidVar = compact ? 'i' : 'pid';
  const statusValueVar = compact ? 'v' : 'status';
  const stateRef = compact ? '$d' : '$state_dir';
  const member = (suffix) => compact ? `"${stateRef}/$s.${suffix}"` : `"$state_dir/${slug}.${suffix}"`;
  const label = compact ? '$s' : slug;
  return [
    'set -uo pipefail',
    ...(compact ? ['s="$CRAWLER_MEMBER_SLUG"'] : []),
    `${stateVar}="$RUNNER_TEMP/crawler-generation/group-${nn}"`,
    `${statusVar}=${member('status')}`,
    `${pidFileVar}=${member('pid')}`,
    `${logVar}=${member('log')}`,
    `${launchVar}="\${CRAWLER_LAUNCH_OUTCOME:-unknown}"`,
    `if [ "$${launchVar}" != "success" ]; then`,
    `  echo "::error::${label}: launch step outcome is $${launchVar}; detached crawler was not started"`,
    '  exit 1',
    'fi',
    `if [ ! -s "$${statusVar}" ] && [ ! -s "$${pidFileVar}" ]; then`,
    `  echo "::error::${label}: launch step succeeded but published neither status nor PID; refusing to wait for the group budget"`,
    '  exit 1',
    'fi',
    `${deadlineVar}=$((SECONDS + ${JOB_TIMEOUT_MINUTES} * 60))`,
    `while [ ! -s "$${statusVar}" ]; do`,
    `  if [ "$SECONDS" -ge "$${deadlineVar}" ]; then`,
    `    echo "::error::${label}: detached crawler did not publish a status before the ${JOB_TIMEOUT_MINUTES} minute group budget"`,
    '    exit 1',
    '  fi',
    `  if [ -s "$${pidFileVar}" ]; then`,
    `    ${pidVar}="$(cat "$${pidFileVar}" 2>/dev/null || true)"`,
    `    if ! [[ "$${pidVar}" =~ ^[1-9][0-9]*$ ]]; then`,
    `      echo "::error::${label}: invalid detached crawler PID: $${pidVar}"`,
    '      exit 1',
    '    fi',
    `    if [ -n "$${pidVar}" ] && ! kill -0 "$${pidVar}" 2>/dev/null; then`,
    '      sleep 1',
    `      if [ ! -s "$${statusVar}" ]; then`,
    `        echo "::error::${label}: detached crawler exited without publishing its status"`,
    '        exit 1',
    '      fi',
    '    fi',
    '  fi',
    '  sleep 2',
    'done',
    `if [ -f "$${logVar}" ]; then`,
    `  cat "$${logVar}"`,
    'else',
    `  echo "::error::${label}: crawler log is missing"`,
    '  exit 1',
    'fi',
    `${statusValueVar}="$(cat "$${statusVar}" 2>/dev/null || true)"`,
    `if ! [[ "$${statusValueVar}" =~ ^[0-9]+$ ]]; then`,
    `  echo "::error::${label}: invalid crawler status: $${statusValueVar}"`,
    '  exit 1',
    'fi',
    `exit "$${statusValueVar}"`,
  ].join('\n');
}

/**
 * WATCHDOG-KILL VISIBILITY. The launcher bounds each detached worker with
 * `timeout --kill-after=30s ${worker_watchdog_minutes}m`; the worker runs the
 * crawler script, and that script holds the per-crawler failure reporter.
 * When the watchdog fires, the reporter dies with the crawler and the
 * launcher records the timeout status on its behalf: 124 when SIGTERM ended
 * the worker, 137 when it had to escalate to SIGKILL after --kill-after. The
 * member then failed with no issue at all (sbb, three generations in a row at
 * the 91 minute watchdog, never reported). The launcher leaves
 * `<crawlerId>.watchdog` (the effective minutes) only in that case — a worker
 * that published its own status (an explicit `targetTimeoutMinutes`, whose
 * reporter runs outside the inner timeout, publishes 124 or 1) has already
 * reported. The finalizer uses this marker as proof of an incomplete crawl
 * only when the crawl-exit signal is absent. The aggregate files the same
 * issue the reporter would have: same stable title, same `--workflow` id, so
 * dedup, escalation and recovery close treat it as one.
 */
const WATCHDOG_KILL_EXIT = 137;
const WATCHDOG_MARK_LINES = [
  `if [ "$terminal_exit" -eq ${TARGET_TIMEOUT_EXIT} ] || [ "$terminal_exit" -eq ${WATCHDOG_KILL_EXIT} ]; then printf '%s\\n' "$worker_watchdog_minutes" > "$watchdog_file"; fi`,
];

/**
 * `slug` is either a literal crawler slug (quarantine aggregate, one block per
 * member) or SHELL_SLUG_VAR (`$slug`, the parameter of the aggregate's shared
 * per-member function). Both render the same runtime text: the issue title,
 * `--workflow` id and annotations the reconciler parses are byte-identical.
 */
const SHELL_SLUG_VAR = '$slug';

function buildWatchdogKillIssueLines(slug, crawlerId = slug) {
  const dynamic = slug === SHELL_SLUG_VAR;
  const quoteArg = (text) => (dynamic ? `"${text}"` : shellQuote(text));
  const statusFile = `"$state_dir/${slug}.status"`;
  return [
    `watchdog_file="$state_dir/${crawlerId}.watchdog"`,
    `watchdog_status="$(cat ${statusFile} 2>/dev/null || true)"`,
    `if [ -e "$watchdog_file" ] && { [ "$watchdog_status" = "${TARGET_TIMEOUT_EXIT}" ] || [ "$watchdog_status" = "${WATCHDOG_KILL_EXIT}" ]; }; then`,
    '  watchdog_minutes="$(cat "$watchdog_file" 2>/dev/null || true)"',
    `  echo "::error::${slug}: the worker watchdog stopped the crawler after \${watchdog_minutes:-?} minutes, before its own failure reporter could run; filing the per-crawler issue from the aggregate"`,
    '  watchdog_description="$(printf \'%s\\n\' \'## Crawler fallito\' '
      + '"**Causa:** il watchdog del worker ha fermato il crawler dopo ${watchdog_minutes:-?} minuti (exit ${watchdog_status}), prima che potesse segnalare il fallimento." '
      + '"**Run:** https://github.com/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}" '
      + '"**Branch:** ${GITHUB_REF_NAME:-}" '
      + '"**Trigger:** ${GITHUB_EVENT_NAME:-}")"',
    `  if ! node scripts/lib/github-issue-creator.mjs --title ${quoteArg(`Crawler Failure: Run ${slug}`)} --description "$watchdog_description" --log-excerpt-file "$state_dir/${slug}.log" --priority 2 --label Bug --workflow ${quoteArg(`Run ${slug}`)} --require-persisted; then`,
    `    echo "::error::${slug}: the watchdog-timeout issue could not be filed; failing the group verdict"`,
    '    failure_count=$((failure_count + 1))',
    '  fi',
    'fi',
  ];
}

/**
 * Name of the shell function the aggregate defines ONCE and calls per member.
 *
 * WORKFLOW SIZE BUDGET (04-10). Unrolled, this classification was ~38 lines
 * (~2.9 KB) per member — 88 KB of a 29-member group's aggregate step. After
 * cr-04b added the crawl-exit record to every member, groups 06 and 14 crossed
 * GitHub's workflow-file size limit (~512,000 bytes) and every push created a
 * failed «workflow file issue» run for them instead of a crawl. The function
 * body is the same classification with `$slug` instead of the literal, so the
 * annotations, summary rows and issue title are unchanged at runtime.
 */
export const AGGREGATE_MEMBER_FUNCTION = 'aggregate_crawler_member';

/**
 * Summarize every crawler independently after the result waiters have run.
 *
 * The result steps intentionally remain red when their own crawler failed, but
 * they are `continue-on-error` steps so GitHub does not skip the next crawler.
 * This normal step is the human-readable join: it reads the durable status
 * files, reports success/failure/missing separately, and always exits zero so
 * a partial batch can still publish the descriptors produced by healthy
 * siblings. The terminal manifest remains fail-closed for the central
 * generation barrier when a receipt is missing.
 */
export function buildCrawlerAggregateShellBody(crawlers, groupIndex, { quarantine = null } = {}) {
  if (quarantine) return buildQuarantineAggregateShellBody(crawlers, groupIndex, quarantine);
  const nn = String(groupIndex).padStart(2, '0');
  const lines = [
    'set -uo pipefail',
    `state_dir="$RUNNER_TEMP/crawler-generation/group-${nn}"`,
    'summary_file="${GITHUB_STEP_SUMMARY:-/dev/null}"',
    'output_file="${GITHUB_OUTPUT:-/dev/null}"',
    'success_count=0',
    'failure_count=0',
    'missing_count=0',
    'systemic_count=0',
    `printf '%s\\n' '### Crawler group ${nn} outcome' >> "$summary_file"`,
    `printf '%s\\n' '| Crawler | Outcome |' '| --- | --- |' >> "$summary_file"`,
  ];
  const slug = SHELL_SLUG_VAR;
  const memberBody = [
    'slug="$1"',
    'crawler_id="${2:-$slug}"',
    `status_file="$state_dir/${slug}.status"`,
    'if [ ! -s "$status_file" ]; then',
    `  echo "::warning::${slug}: no terminal status was published"`,
    `  printf '%s\\n' "| ${slug} | missing status |" >> "$summary_file"`,
    '  missing_count=$((missing_count + 1))',
    'else',
    '  status="$(cat "$status_file" 2>/dev/null || true)"',
    '  if ! [[ "$status" =~ ^[0-9]+$ ]]; then',
    `    echo "::error::${slug}: invalid terminal status: $status"`,
    `    printf '%s\\n' "| ${slug} | invalid status |" >> "$summary_file"`,
    '    failure_count=$((failure_count + 1))',
    `  elif [ "$status" -eq ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT} ]; then`,
    `    echo "::error::${slug}: global data-pipeline lease hit consecutive transient Firestore errors (exit ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT}); this generation will not retry and no per-crawler issue will be filed (systemic class)"`,
    `    printf '%s\\n' "| ${slug} | global lease transient error (45) |" >> "$summary_file"`,
    '    failure_count=$((failure_count + 1))',
    `  elif [ "$status" -eq ${TARGET_TIMEOUT_EXIT} ]; then`,
    `    echo "::error::${slug}: target timeout recorded as an actionable failure (exit ${TARGET_TIMEOUT_EXIT})"`,
    `    printf '%s\\n' "| ${slug} | target timeout (124) |" >> "$summary_file"`,
    '    failure_count=$((failure_count + 1))',
    `  elif [ "$status" -eq ${RUNNER_SHUTDOWN_EXIT} ]; then`,
    `    echo "::warning::${slug}: runner shutdown recorded as systemic outcome (exit ${RUNNER_SHUTDOWN_EXIT}); no per-crawler issue filed"`,
    `    printf '%s\\n' "| ${slug} | systemic runner shutdown (143) |" >> "$summary_file"`,
    '    systemic_count=$((systemic_count + 1))',
    '  elif [ "$status" -eq 0 ]; then',
    `    printf '%s\\n' "| ${slug} | success |" >> "$summary_file"`,
    '    success_count=$((success_count + 1))',
    '  else',
    `    echo "::error::${slug}: crawler exited with status $status"`,
    `    printf '| %s | failed (%s) |\\n' "${slug}" "$status" >> "$summary_file"`,
    '    failure_count=$((failure_count + 1))',
    '  fi',
    'fi',
    ...buildWatchdogKillIssueLines(slug, '$crawler_id'),
  ];
  lines.push(
    `${AGGREGATE_MEMBER_FUNCTION}() {`,
    ...memberBody.map((line) => `  ${line}`),
    '}',
    ...crawlers.map((crawler) => {
      const crawlerId = buildCrawlerStepEnv(crawler, '').JOBS_HOUSEKEEPING_SCOPE || crawler.slug;
      const crawlerIdArg = crawlerId === crawler.slug ? '' : ` ${shellQuote(crawlerId)}`;
      return `${AGGREGATE_MEMBER_FUNCTION} ${shellQuote(crawler.slug)}${crawlerIdArg}`;
    }),
  );
  lines.push(
    `printf '%s\\n' "**Summary:** $success_count succeeded, $failure_count failed, $missing_count missing, $systemic_count systemic." >> "$summary_file"`,
    // A runner shutdown (143) is not a crawler defect, so it files no
    // per-crawler issue, but it is not a completed crawl either: counting it
    // as success let a group whose members were ALL interrupted report
    // «all 0 crawler members completed successfully» and hand the finalizer a
    // successful generation with those crawlers' data never refreshed.
    'if [ "$failure_count" -gt 0 ] || [ "$missing_count" -gt 0 ] || [ "$systemic_count" -gt 0 ]; then',
    '  wait_outcome=failure',
    'else',
    '  wait_outcome=success',
    'fi',
    `printf '%s\\n' "success_count=$success_count" "failure_count=$failure_count" "missing_count=$missing_count" "systemic_count=$systemic_count" "wait_outcome=$wait_outcome" >> "$output_file"`,
    'exit 0',
  );
  return lines.join('\n');
}

/**
 * The quarantine group's aggregate (data/crawler-quarantine.json).
 *
 * Same per-crawler classification as buildCrawlerAggregateShellBody, with two
 * differences:
 *
 *   - the failure of a crawler whose registry entry records a KNOWN failure
 *     (`failingSince` + issue) is counted as `tolerated` until its deadline
 *     (inclusive, UTC date) and reported as a warning naming the issue; after
 *     the deadline it is a real failure again, with an error saying the
 *     quarantine expired. Every other failure — a new one, or a crawler that
 *     was green (a regression) — stays a real failure;
 *   - it emits one machine-readable notice with every member's outcome, the
 *     observation scripts/crawler-quarantine-review.mjs counts waves on. The
 *     runner keeps at most 10 error annotations per step, so the per-crawler
 *     errors alone cannot be the record.
 *
 * `wait_outcome` is unchanged: a tolerated crawler still produced no data, so
 * the generation manifest keeps treating it as incomplete.
 */
function buildQuarantineAggregateShellBody(crawlers, groupIndex, quarantine) {
  const nn = String(groupIndex).padStart(2, '0');
  const tolerated = quarantine.tolerated ?? new Map();
  const lines = [
    'set -uo pipefail',
    `state_dir="$RUNNER_TEMP/crawler-generation/group-${nn}"`,
    'summary_file="${GITHUB_STEP_SUMMARY:-/dev/null}"',
    'output_file="${GITHUB_OUTPUT:-/dev/null}"',
    'success_count=0',
    'failure_count=0',
    'missing_count=0',
    'systemic_count=0',
    'tolerated_count=0',
    ...(tolerated.size > 0
      ? ['quarantine_today="${CRAWLER_QUARANTINE_TODAY:-$(date -u +%F)}"']
      : []),
    "outcomes_json=''",
    `printf '%s\\n' '### Crawler group ${nn} outcome (quarantine group)' >> "$summary_file"`,
    `printf '%s\\n' '| Crawler | Outcome |' '| --- | --- |' >> "$summary_file"`,
  ];
  for (const crawler of crawlers) {
    const slug = crawler.slug;
    const crawlerId = buildCrawlerStepEnv(crawler, '').JOBS_HOUSEKEEPING_SCOPE || slug;
    const known = tolerated.get(slug);
    const failureBranch = known
      ? [
          `  elif [[ ! "$quarantine_today" > "${known.deadline}" ]]; then`,
          `    echo "::warning::${slug}: fallimento noto in quarantena (exit $status), tracciato da #${known.issue} fino al ${known.deadline}; escluso dal verdetto del gruppo"`,
          `    printf '| ${slug} | failed (%s), noto: #${known.issue} fino al ${known.deadline} |\\n' "$status" >> "$summary_file"`,
          '    tolerated_count=$((tolerated_count + 1))',
          '    outcome=failure',
          '  else',
          `    echo "::error::${slug}: quarantena scaduta il ${known.deadline} senza recupero (issue #${known.issue}, exit $status); il crawler va riparato o ritirato"`,
          `    printf '| ${slug} | failed (%s), quarantena scaduta il ${known.deadline} |\\n' "$status" >> "$summary_file"`,
          '    failure_count=$((failure_count + 1))',
          '    outcome=failure',
          '  fi',
        ]
      : [
          '  else',
          `    echo "::error::${slug}: crawler exited with status $status"`,
          `    printf '| ${slug} | failed (%s) |\\n' "$status" >> "$summary_file"`,
          '    failure_count=$((failure_count + 1))',
          '    outcome=failure',
          '  fi',
        ];
    lines.push(
      `status_file="$state_dir/${slug}.status"`,
      'if [ ! -s "$status_file" ]; then',
      `  echo "::warning::${slug}: no terminal status was published"`,
      `  printf '%s\\n' '| ${slug} | missing status |' >> "$summary_file"`,
      '  missing_count=$((missing_count + 1))',
      '  outcome=missing',
      'else',
      '  status="$(cat "$status_file" 2>/dev/null || true)"',
      '  if ! [[ "$status" =~ ^[0-9]+$ ]]; then',
      `    echo "::error::${slug}: invalid terminal status: $status"`,
      `    printf '%s\\n' '| ${slug} | invalid status |' >> "$summary_file"`,
      '    failure_count=$((failure_count + 1))',
      '    outcome=failure',
      `  elif [ "$status" -eq ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT} ]; then`,
      `    echo "::error::${slug}: global data-pipeline lease hit consecutive transient Firestore errors (exit ${GLOBAL_LEASE_TRANSIENT_ERROR_EXIT}); this generation will not retry and no per-crawler issue will be filed (systemic class)"`,
      `    printf '%s\\n' '| ${slug} | global lease transient error (45) |' >> "$summary_file"`,
      '    failure_count=$((failure_count + 1))',
      '    outcome=failure',
      `  elif [ "$status" -eq ${RUNNER_SHUTDOWN_EXIT} ]; then`,
      `    echo "::warning::${slug}: runner shutdown recorded as systemic outcome (exit ${RUNNER_SHUTDOWN_EXIT}); no per-crawler issue filed"`,
      `    printf '%s\\n' '| ${slug} | systemic runner shutdown (143) |' >> "$summary_file"`,
      '    systemic_count=$((systemic_count + 1))',
      '    outcome=systemic',
      '  elif [ "$status" -eq 0 ]; then',
      `    printf '%s\\n' '| ${slug} | success |' >> "$summary_file"`,
      '    success_count=$((success_count + 1))',
      '    outcome=success',
      ...failureBranch,
      'fi',
      ...buildWatchdogKillIssueLines(slug, crawlerId),
      `outcomes_json="\${outcomes_json}\${outcomes_json:+,}\\"${slug}\\":\\"$outcome\\""`,
    );
  }
  lines.push(
    `printf '%s\\n' "**Summary:** $success_count succeeded, $failure_count failed, $tolerated_count known failures in quarantine, $missing_count missing, $systemic_count systemic." >> "$summary_file"`,
    'if [ "$failure_count" -gt 0 ] || [ "$tolerated_count" -gt 0 ] || [ "$missing_count" -gt 0 ] || [ "$systemic_count" -gt 0 ]; then',
    '  wait_outcome=failure',
    'else',
    '  wait_outcome=success',
    'fi',
    `echo "::notice title=${QUARANTINE_OUTCOMES_NOTICE_TITLE}::{\\"schemaVersion\\":1,\\"group\\":\\"${nn}\\",\\"outcomes\\":{$outcomes_json}}"`,
    `printf '%s\\n' "success_count=$success_count" "failure_count=$failure_count" "missing_count=$missing_count" "systemic_count=$systemic_count" "tolerated_count=$tolerated_count" "wait_outcome=$wait_outcome" >> "$output_file"`,
    'exit 0',
  );
  return lines.join('\n');
}

/** Keep the group visibly failed, but only after every crawler was observed. */
export function buildCrawlerAggregateFailureGateShellBody({ quarantine = false } = {}) {
  if (quarantine) return buildQuarantineFailureGateShellBody();
  return [
    'set -euo pipefail',
    'aggregate_outcome="${CRAWLER_AGGREGATE_OUTCOME:-failure}"',
    'success_count="${CRAWLER_AGGREGATE_SUCCESS:-invalid}"',
    'failure_count="${CRAWLER_AGGREGATE_FAILURES:-invalid}"',
    'missing_count="${CRAWLER_AGGREGATE_MISSING:-invalid}"',
    'systemic_count="${CRAWLER_AGGREGATE_SYSTEMIC:-0}"',
    'if [ "$aggregate_outcome" != "success" ]; then',
    '  echo "::error::crawler aggregate step did not complete; group failed after preserving already-running siblings"',
    '  exit 1',
    'fi',
    'for count in "$success_count" "$failure_count" "$missing_count" "$systemic_count"; do',
    '  if ! [[ "$count" =~ ^[0-9]+$ ]]; then',
    '    echo "::error::crawler aggregate produced an invalid count: $count"',
    '    exit 1',
    '  fi',
    'done',
    'if [ "$failure_count" -gt 0 ] || [ "$missing_count" -gt 0 ]; then',
    '  echo "::error::crawler group completed with $success_count succeeded, $failure_count failed, $missing_count missing, $systemic_count systemic; healthy siblings were preserved, but the group remains failed until incomplete crawlers are recovered"',
    '  exit 1',
    'fi',
    'if [ "$systemic_count" -gt 0 ]; then',
    '  echo "::error::crawler group interrupted: $systemic_count member(s) stopped by a runner shutdown (exit 143) before completing; $success_count succeeded and were preserved, no per-crawler issue filed (systemic class), and the interrupted crawlers keep their previous data until the next wave"',
    '  exit 1',
    'fi',
    'echo "✅ all $success_count crawler members completed successfully; $systemic_count systemic outcomes recorded"',
  ].join('\n');
}

/**
 * The quarantine group's gate: identical to the normal one, except that known
 * failures still inside their deadline (`tolerated_count`) do not fail it. The
 * aggregate has already turned an expired one into a real failure.
 */
function buildQuarantineFailureGateShellBody() {
  return [
    'set -euo pipefail',
    'aggregate_outcome="${CRAWLER_AGGREGATE_OUTCOME:-failure}"',
    'success_count="${CRAWLER_AGGREGATE_SUCCESS:-invalid}"',
    'failure_count="${CRAWLER_AGGREGATE_FAILURES:-invalid}"',
    'missing_count="${CRAWLER_AGGREGATE_MISSING:-invalid}"',
    'systemic_count="${CRAWLER_AGGREGATE_SYSTEMIC:-0}"',
    'tolerated_count="${CRAWLER_AGGREGATE_TOLERATED:-invalid}"',
    'if [ "$aggregate_outcome" != "success" ]; then',
    '  echo "::error::crawler aggregate step did not complete; group failed after preserving already-running siblings"',
    '  exit 1',
    'fi',
    'for count in "$success_count" "$failure_count" "$missing_count" "$systemic_count" "$tolerated_count"; do',
    '  if ! [[ "$count" =~ ^[0-9]+$ ]]; then',
    '    echo "::error::crawler aggregate produced an invalid count: $count"',
    '    exit 1',
    '  fi',
    'done',
    'if [ "$failure_count" -gt 0 ] || [ "$missing_count" -gt 0 ]; then',
    '  echo "::error::crawler group completed with $success_count succeeded, $failure_count failed, $missing_count missing, $systemic_count systemic; healthy siblings were preserved, $tolerated_count known failures are excluded by the quarantine registry, and the failures counted here are new, regressions or past their deadline"',
    '  exit 1',
    'fi',
    'if [ "$systemic_count" -gt 0 ]; then',
    '  echo "::error::crawler group interrupted: $systemic_count member(s) stopped by a runner shutdown (exit 143) before completing; $success_count succeeded and were preserved, no per-crawler issue filed (systemic class), and the interrupted crawlers keep their previous data until the next wave"',
    '  exit 1',
    'fi',
    'if [ "$tolerated_count" -gt 0 ]; then',
    '  echo "::warning::quarantine group: $success_count succeeded, $tolerated_count known failures excluded from the verdict until their deadline (data/crawler-quarantine.json); no new failure"',
    'fi',
    'echo "✅ quarantine group: $success_count succeeded, $tolerated_count known failures tolerated, no new failure or regression; $systemic_count systemic outcomes recorded"',
  ].join('\n');
}

/**
 * Merge a crawler's runStep + postSteps env maps into one map for the
 * step's own YAML `env:` mapping (plus the per-crawler SLUG_HISTORY_SUMMARY_FILE).
 *
 * Root-cause fix for #3713: values containing a GitHub Actions expression
 * (`${{ ... }}`) must never be text-spliced into the shell script body as
 * `export KEY="${{ ... }}"` — GitHub substitutes `${{ ... }}` with its
 * resolved literal text BEFORE the shell parses the line, so a resolved
 * value containing `"` or a backtick (e.g. a dispatch input an actor
 * controls, like `skip_ai_translation`) breaks out of the quoting and the
 * rest of the line re-executes as shell (injection). Declaring the same
 * value in the step's YAML `env:` map instead means GitHub assigns it
 * directly as a process env var — never re-parsed by any shell — exactly
 * how step-level `env:` already worked in each of the 581 original
 * per-crawler workflows before consolidation.
 *
 * The 3 crawlers (hoch-health, hopital-de-lavaux, spital-lachen) where a key
 * appears in more than one source step (`GH_TOKEN` via both
 * `secrets.GITHUB_TOKEN` and `github.token`) are safe to merge: both
 * expressions resolve to the identical runtime token value.
 *
 * @param {{ runStep?: { env?: Record<string, string> }, postSteps?: Array<{ env?: Record<string, string> }> }} crawler
 * @param {string} summaryFile
 */
function buildCrawlerStepEnv(crawler, summaryFile) {
  const merged = {
    SLUG_HISTORY_SUMMARY_FILE: summaryFile,
    // The crawler AI lane uses the Codex subscription through the private
    // broker created by the setup action below. Do not pass the Claude OAuth
    // credential into a background crawler: it would re-enable the legacy
    // Haiku lane and expose a shared subscription to every child process.
    // The Codex Luna Max lane is reached through that broker; only its socket
    // capability crosses the background-process boundary. Most crawlers route
    // callLLM through dedicated-crawler-common.mjs / shared-jobs-crawler.mjs.
  };
  Object.assign(merged, crawler.runStep?.env ?? {});
  for (const step of crawler.postSteps ?? []) {
    Object.assign(merged, step.env ?? {});
  }
  // CODEX_AUTH_JSON is deliberately scoped to the setup action below. The
  // crawler shell is backgrounded and may spawn arbitrary post-steps; putting
  // the subscription secret here would expose it to every one of those
  // processes. The setup action receives the raw secret only on its bootstrap
  // step and exposes a private broker endpoint as an action output. Never put
  // the raw credential in this background step's env map.
  delete merged.CODEX_AUTH_JSON;
  // Force the endpoint to the setup action output after merging manifest env
  // maps, so a crawler cannot accidentally replace the capability reference
  // with a job-wide variable or a user-controlled value.
  merged.CODEX_AUTH_BROKER_SOCKET = '${{ steps.setup_claude_haiku_fallback.outputs.codex_auth_broker_socket }}';
  // Keep provider selection out of the process-wide environment. The crawler
  // invokes create-article.mjs, which already passes Codex as a per-call
  // preference only to body generation. A global AI_MODELS_PREFER would also
  // affect the pre-spend classifier and could consume the run's one-shot
  // Codex marker before the body call reaches the intended lane.
  return Object.fromEntries(
    Object.entries(merged).map(([key, value]) => [key, normalizeCrawlerInputReferences(value)]),
  );
}

function crawlerGenerationMembers(group) {
  return group.members
    .map((crawler) => {
      const env = buildCrawlerStepEnv(crawler, `/tmp/slug-history-summary-${crawler.slug}.txt`);
      if (typeof env.JOBS_HOUSEKEEPING_SCOPE !== 'string' || env.JOBS_HOUSEKEEPING_SCOPE.length === 0 ||
          typeof env.JOBS_SLICE_FILE !== 'string' || env.JOBS_SLICE_FILE.length === 0) {
        throw new Error(`${crawler.slug}: missing crawler generation identity or primary slice`);
      }
      if (env.CRAWLER_SLICE_ONLY !== '1') {
        throw new Error(
          `${crawler.slug}: grouped crawler must set CRAWLER_SLICE_ONLY=1; per-worker global assembly is not allowed`,
        );
      }
      return {
        crawlerId: env.JOBS_HOUSEKEEPING_SCOPE,
        primarySlice: env.JOBS_SLICE_FILE,
      };
    })
    .sort((left, right) => left.crawlerId < right.crawlerId ? -1 : left.crawlerId > right.crawlerId ? 1 : 0);
}

function crawlerGenerationRosterFromGroups(groups) {
  const rosterGroups = {};
  const primarySlices = {};
  groups.forEach((group, index) => {
    const groupId = String(index + 1).padStart(2, '0');
    const members = crawlerGenerationMembers(group);
    rosterGroups[groupId] = members.map(({ crawlerId }) => crawlerId);
    for (const { crawlerId, primarySlice } of members) primarySlices[crawlerId] = primarySlice;
  });
  return createCrawlerGenerationRoster(rosterGroups, primarySlices);
}

export function crawlerGenerationLedgerPersistenceRun() {
  return buildTokenBoundCommitRetryRun({
    command: [
      'if ! node scripts/ci/validate-workflow-data.mjs --kind crawler-generation-ledger --file data/crawler-generation-ledger.jsonl; then',
      '  echo "::error::crawler generation ledger validation failed; data/crawler-generation-ledger.jsonl was not committed"',
      '  echo "❌ crawler generation ledger validation failed; data/crawler-generation-ledger.jsonl was not committed" >> "$GITHUB_STEP_SUMMARY"',
      '  exit 1',
      'fi',
      'bash scripts/lib/git-commit-data.sh --extra-only "Record crawler generation ledger" data/crawler-generation-ledger.jsonl',
    ].join('\n'),
    label: 'crawler generation ledger',
    nonRetryableFailureLines: [
      `    if [ "$git_commit_exit" -eq ${GROUP_SHARED_PRECONDITION_EXIT} ]; then`,
      `      echo "::error::crawler generation ledger: shared deferred-commit precondition failed (exit ${GROUP_SHARED_PRECONDITION_EXIT})"`,
      `      echo "❌ crawler generation ledger: shared deferred-commit precondition failed (exit ${GROUP_SHARED_PRECONDITION_EXIT})" >> "$GITHUB_STEP_SUMMARY"`,
      '    else',
      '      echo "::error::crawler generation ledger persistence failed (exit $git_commit_exit)"',
      '      echo "❌ crawler generation ledger persistence failed (exit $git_commit_exit)" >> "$GITHUB_STEP_SUMMARY"',
      '    fi',
    ],
  });
}

function crawlerGenerationFinalizerFailureRun() {
  return [
    'echo "::error::crawler generation finalizer failed; ledger persistence skipped so a missing/partial manifest cannot be recorded as success"',
    'echo "❌ crawler generation finalizer failed; ledger persistence skipped (no false-success ledger entry)" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"',
  ].join('\n');
}

function crawlerGenerationTerminalSteps(groupIndex, expectedCrawlers) {
  const nn = String(groupIndex).padStart(2, '0');
  const output = `\${{ runner.temp }}/crawler-generation/crawler-group-${nn}-terminal.json`;
  return [
    {
      name: 'Finalize crawler generation manifest (shadow)',
      id: 'crawler-generation-finalizer',
      if: 'always()',
      'continue-on-error': true,
      env: {
        CRAWLER_GENERATION_GROUP: nn,
        CRAWLER_GENERATION_TOKEN: CRAWLER_GENERATION_TOKEN_EXPR,
        CRAWLER_GENERATION_CALLER_REPOSITORY: '${{ github.repository }}',
        CRAWLER_GENERATION_CALLER_RUN_ID: '${{ github.run_id }}',
        CRAWLER_GENERATION_CALLER_RUN_ATTEMPT: '${{ github.run_attempt }}',
        // Every crawler result is continue-on-error so siblings can finish.
        // `job.status` is therefore still `success` here even when the
        // aggregate has recorded failures; consume the aggregate's explicit
        // verdict instead of publishing a false-success terminal manifest.
        CRAWLER_GENERATION_WAIT_OUTCOME: "\${{ steps.crawler_aggregate.outputs.wait_outcome || 'failure' }}",
        CRAWLER_GENERATION_EXPECTED_CRAWLERS: JSON.stringify(expectedCrawlers),
        CRAWLER_GENERATION_OUTPUT: output,
        CRAWLER_GENERATION_LEDGER_PATH,
      },
      run: 'node scripts/crawler-group-generation-finalizer.mjs',
    },
    {
      name: 'Report crawler generation finalizer failure',
      if: "always() && steps.crawler-generation-finalizer.outcome == 'failure'",
      'continue-on-error': true,
      run: crawlerGenerationFinalizerFailureRun(),
    },
    {
      name: 'Persist crawler generation ledger',
      if: "always() && steps.crawler-generation-finalizer.outcome == 'success'",
      env: { CRAWLER_GENERATION_RECEIPT_DIR: '', SKIP_AI_TRANSLATION: '1' },
      run: crawlerGenerationLedgerPersistenceRun(),
    },
    {
      name: 'Upload crawler generation manifest (shadow)',
      if: 'always()',
      'continue-on-error': true,
      uses: 'actions/upload-artifact@v7',
      with: {
        name: `crawler-group-${nn}-terminal-\${{ github.run_id }}`,
        path: output,
        'if-no-files-found': 'error',
        overwrite: true,
        'retention-days': CRAWLER_GENERATION_ARTIFACT_RETENTION_DAYS,
      },
    },
  ];
}

/**
 * Stop any detached group-23 launcher still waiting for a slot, then remove
 * its temporary scripts, status files, and semaphore files. Only process
 * groups whose command line points into this run's state directory are
 * signalled; an uncertain process group leaves the files in place.
 */
export function cleanupCrawlerGenerationState({ phase = 'final' } = {}) {
  if (phase !== 'startup' && phase !== 'final') {
    throw new Error(`unsupported crawler generation cleanup phase: ${phase}`);
  }
  const startup = phase === 'startup';
  return {
    name: startup ? 'Cleanup stale crawler generation state' : 'Cleanup crawler generation state',
    ...(startup ? {} : { if: 'always()', 'continue-on-error': true }),
    run: [
      'set -uo pipefail',
      'runner_temp="${RUNNER_TEMP:-}"',
      'runner_temp="${runner_temp%/}"',
      'case "$runner_temp" in /*[!/]*) ;; *)',
      '  echo "::warning::crawler generation cleanup skipped: RUNNER_TEMP is unavailable or unsafe"',
      '  exit 0',
      '  ;;',
      'esac',
      'generation_dir="$runner_temp/crawler-generation"',
      'if [ -L "$generation_dir" ]; then',
      '  echo "::warning::crawler generation cleanup refused a symlinked generation directory"',
      '  exit 1',
      'fi',
      'state_dir="$generation_dir/group-23"',
      'if [ ! -d "$state_dir" ]; then exit 0; fi',
      'if [ -L "$state_dir" ]; then',
      '  echo "::warning::crawler generation cleanup refused a symlinked state directory"',
      '  exit 1',
      'fi',
      'cleanupCrawlerGenerationState() {',
      '  local own_pgid process_listing process_groups process_states active_groups pgid active',
      '  own_pgid="$(ps -o pgid= -p "$$" 2>/dev/null | tr -d \'[:space:]\')"',
      '  if ! [[ "$own_pgid" =~ ^[1-9][0-9]*$ ]]; then',
      '    echo "::warning::crawler generation cleanup could not identify its own process group"',
      '    return 1',
      '  fi',
      '  if ! process_listing="$(ps -ww -eo pgid=,comm=,args= 2>/dev/null)"; then',
      '    echo "::warning::crawler generation cleanup could not inspect runner processes"',
      '    return 1',
      '  fi',
      "  process_groups=\"$(printf '%s\\n' \"$process_listing\" | awk -v target=\"$state_dir/\" '$2 ~ /^(bash|timeout|flock|nohup|setsid)$/ && index($0, target) > 0 { print $1 }' | sort -nu)\"",
      '  for pgid in $process_groups; do',
      '    if ! [[ "$pgid" =~ ^[1-9][0-9]*$ ]] || [ "$pgid" -le 1 ] || [ "$pgid" = "$own_pgid" ]; then',
      '      echo "::warning::crawler generation cleanup refused an unsafe process group: $pgid"',
      '      return 1',
      '    fi',
      '  done',
      '  for pgid in $process_groups; do kill -TERM -- "-$pgid" 2>/dev/null || true; done',
      '  active=0',
      '  for _ in 1 2 3 4 5; do',
      '    if ! process_states="$(ps -ww -eo pgid=,stat= 2>/dev/null)"; then',
      '      echo "::warning::crawler generation cleanup could not verify terminated workers"',
      '      return 1',
      '    fi',
      "    active_groups=\"$(printf '%s\\n' \"$process_states\" | awk '$2 !~ /^Z/ { print $1 }' | sort -nu)\"",
      '    active=0',
      '    for pgid in $process_groups; do',
      '      case " $active_groups " in *" $pgid "*) active=1 ;; esac',
      '    done',
      '    [ "$active" -eq 1 ] || break',
      '    sleep 1',
      '  done',
      '  if [ "$active" -eq 1 ]; then',
      '    for pgid in $process_groups; do',
      '      case " $active_groups " in *" $pgid "*) kill -KILL -- "-$pgid" 2>/dev/null || true ;; esac',
      '    done',
      '    for _ in 1 2 3; do',
      '      if ! process_states="$(ps -ww -eo pgid=,stat= 2>/dev/null)"; then',
      '        echo "::warning::crawler generation cleanup could not verify killed workers"',
      '        return 1',
      '      fi',
      "      active_groups=\"$(printf '%s\\n' \"$process_states\" | awk '$2 !~ /^Z/ { print $1 }' | sort -nu)\"",
      '      active=0',
      '      for pgid in $process_groups; do',
      '        case " $active_groups " in *" $pgid "*) active=1 ;; esac',
      '      done',
      '      [ "$active" -eq 1 ] || break',
      '      sleep 1',
      '    done',
      '  fi',
      '  if [ "$active" -eq 1 ]; then',
      '    echo "::warning::crawler generation cleanup left state intact because a worker is still running"',
      '    return 1',
      '  fi',
      '  if ! rm -rf "$state_dir"; then',
      '    echo "::warning::crawler generation cleanup could not remove the state directory"',
      '    return 1',
      '  fi',
      '  echo "🧹 Removed crawler generation temporary files and slot locks."',
      '}',
      'cleanupCrawlerGenerationState',
    ].join('\n'),
  };
}

/**
 * The broker serves a bounded sequence of Codex Luna Max requests. Keep an
 * explicit always-run cleanup at the end of the job as well: this covers runs
 * that never reach Codex and persistent runners where the TTL should remain
 * only a backstop, not the normal lifecycle.
 */
function codexAuthBrokerCleanupStep() {
  return {
    name: 'Cleanup Codex auth broker',
    if: 'always()',
    'continue-on-error': true,
    env: {
      CODEX_AUTH_BROKER_SOCKET: '${{ steps.setup_claude_haiku_fallback.outputs.codex_auth_broker_socket }}',
    },
    run: [
      'if [ -z "$CODEX_AUTH_BROKER_SOCKET" ] || [ ! -S "$CODEX_AUTH_BROKER_SOCKET" ]; then exit 0; fi',
      'node .github/actions/setup-claude-haiku-fallback/codex-auth-broker.mjs --cleanup --socket "$CODEX_AUTH_BROKER_SOCKET" || echo "::warning::Codex auth broker cleanup did not complete"',
    ].join('\n'),
  };
}

/** Gli script di package.json servono all'analizzatore per risolvere `npm run <x>`. */
let PKG_SCRIPTS = null;
function npmScriptsForAnalyzer() {
  if (!PKG_SCRIPTS) {
    const root = path.resolve(fileURLToPath(import.meta.url), '../..');
    PKG_SCRIPTS = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {};
  }
  return PKG_SCRIPTS;
}

/** Build the YAML object (as a JS object, serialized via `yaml` lib) for one group workflow. */
const GENERATED_GROUP_PERMISSIONS = Object.freeze({ contents: 'write', issues: 'write' });
const LOGIC_GROUP_PERMISSIONS = Object.freeze({ contents: 'read' });
const STANDALONE_PERMISSIONS = Object.freeze({ actions: 'read', contents: 'read', issues: 'write' });

function buildCrawlerResultStepEnv(crawler, { tightShell = false } = {}) {
  return {
    CRAWLER_LAUNCH_OUTCOME: `\${{ steps['crawler-launch-${crawler.slug}'].outcome }}`,
    ...(tightShell ? { CRAWLER_MEMBER_SLUG: crawler.slug } : {}),
  };
}

function buildGroupWorkflowObject(
  groupIndex,
  group,
  needsPlaywright,
  installCommand,
  { quarantine = null, compactShell = false, tightShell = false } = {},
) {
  const groupName = `crawler-group-${String(groupIndex).padStart(2, '0')}`;
  const runtimeInputs = crawlerRuntimeInputsForGroup(group.members);

  const steps = [];

  steps.push({
    name: 'Checkout',
    uses: 'actions/checkout@v7',
    with: { 'fetch-depth': 50 },
  });

  // Fail fast on a malformed explicit generation token. The commit path
  // rejects it anyway (fail-closed), but only after every member has crawled:
  // on 2026-09-27 five manual dispatches with `backlog-100-…` tokens burned
  // 30-60 minutes each and marked every member exit 43.
  steps.push(crawlerGenerationTokenPreflightStep());

  steps.push(restoreCrawlerAiCacheStep(groupName));

  steps.push({
    name: 'Setup Node.js',
    uses: 'actions/setup-node@v7',
    with: { 'node-version': '22', cache: 'npm' },
  });

  // The group install command is a group-level execution contract. Preserve
  // the existing command when a committed workflow is being regenerated so
  // moving one crawler cannot silently change dependency lifecycle handling
  // for every sibling already in that group. For a first render (no existing
  // artifact to preserve), the caller derives the safe command from the
  // members' original prep steps.
  steps.push({
    name: 'Install dependencies',
    run: installCommand,
  });

  // Translation cache files are runtime-only. Restore the latest immutable
  // archive after dependencies and publish this run's hydrated directory
  // after the group has finished; a miss only costs translation work.
  steps.push(translationCacheRestoreStep(groupName));
  steps.push(translationCachePrepareStep());

  if (needsPlaywright) {
    steps.push({
      name: 'Install Playwright browsers',
      run: 'npx playwright install --with-deps chromium',
    });
  }

  // Shared credentials and global-write lease bootstrap. Without Firebase,
  // there is no cross-group lock for the shared main-ref writer, so stop this
  // run before the finalizer can commit any crawler output.
  steps.push({
    name: 'Prepare Firebase credentials and global data lease',
    env: { FIREBASE_SERVICE_ACCOUNT_JSON: '${{ secrets.FIREBASE_SERVICE_ACCOUNT_JSON }}' },
    run: [
      'if [ -n "$FIREBASE_SERVICE_ACCOUNT_JSON" ]; then',
      '  printf \'%s\' "$FIREBASE_SERVICE_ACCOUNT_JSON" > /tmp/firebase-sa.json',
      'else',
      '  echo "::error::FIREBASE_SERVICE_ACCOUNT_JSON is required to acquire the global data pipeline lease; refusing to continue to shared crawler commits."',
      '  exit 1',
      'fi',
      'echo "GOOGLE_APPLICATION_CREDENTIALS=/tmp/firebase-sa.json" >> "$GITHUB_ENV"',
      'echo "DATA_PIPELINE_LEASE=1" >> "$GITHUB_ENV"',
    ].join('\n'),
  });

  steps.push({
    name: 'Load secrets from Remote Config',
    env: { GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}' },
    run: [
      'node scripts/load-rc-env.mjs',
      'echo "GH_TOKEN=$GH_TOKEN" >> "$GITHUB_ENV"',
    ].join('\n'),
  });

  // #7091 — refuse to start if the live cross-repo run of this same group is
  // already in flight (see scripts/check-crawler-group-live-run.mjs for why
  // this cannot be a `concurrency:` block instead). Must run after the RC
  // load above so GITHUB_PAT_NANAKO is in $GITHUB_ENV.
  steps.push(liveRunGuardStep(groupName));

  // OmniRoute (ON by default, RC kill-switch ENABLE_OMNIROUTE_FALLBACK='0')
  // — self-hosted local AI gateway, offered in ai-models.mjs's DEFAULT_CHAIN
  // as AI_MODELS.OMNIROUTE_AUTO. Since 2026-07-29 (AI_COMPETING_TIERS
  // default, see ai-models.mjs's _lastResortTier doc comment) this tier is
  // tier-0 BY DEFAULT — it competes on real score against the direct
  // free-tier providers, it is not pinned relative to LOCAL_FALLBACK by tier
  // rank anymore (AI_COMPETING_TIERS='' restores
  // that). Shared composite action: see
  // .github/actions/setup-omniroute/action.yml for the full rationale +
  // incident history. Must run before the per-crawler steps below so
  // OMNIROUTE_ENABLED is set in $GITHUB_ENV in time for every launcher
  // to inherit it (no per-step env: needed — GITHUB_ENV writes made by
  // a synchronous step before the launch loop are visible to every subsequent
  // launcher in the same job, same mechanism the RC kill-switch flag
  // itself relies on below).
  steps.push({ uses: './.github/actions/setup-omniroute' });

  // Codex Luna Max article lane (ON by default, historical kill-switch '0').
  // The setup action installs the pinned Codex CLI and exposes only a private
  // bounded broker socket to the per-crawler steps below. Its raw subscription
  // credential never enters a crawler environment.
  steps.push({
    id: 'setup_claude_haiku_fallback',
    uses: './.github/actions/setup-claude-haiku-fallback',
    // Keep the Codex secret on the setup action's process only. That action
    // keeps it in a bounded broker and exposes only a socket output to the
    // individual crawler AI steps; no raw secret enters any crawler step.
    with: { codex_auth_json: '${{ secrets.CODEX_AUTH_JSON }}' },
  });

  // The detached worker/launcher are the same for every member: install them
  // once here instead of unrolling ~4 KB of identical shell into each launch
  // step (see buildCrawlerSharedLauncherShellBody). Placed before the sentinel
  // so a failure keeps every member launcher from starting.
  steps.push({
    name: 'Install shared crawler launcher',
    run: buildCrawlerSharedLauncherShellBody(groupIndex),
  });

  // This sentinel separates a shared bootstrap failure from an individual
  // crawler failure. Launchers may run after a previous launch step fails, but
  // they must not start at all when checkout/dependencies/secrets/AI setup did
  // not complete for the group.
  steps.push({
    name: 'Confirm crawler shared setup succeeded',
    id: 'crawler_group_setup',
    run: 'true',
  });

  // The token is minted right before the launch steps, which all fire within
  // a minute or two; relay members then start at once on a private slot (see
  // buildCrawlerLaunchShellBody), so the one-hour token is used fresh.
  const relayMembers = sourceRelayMembers(group.members);
  if (relayMembers.length > 0) {
    const hasRequiredRelay = group.members.some((crawler) => SOURCE_RELAY_CRAWLER_SLUGS.includes(crawler.slug));
    steps.push(sourceRelayAuthStep(relayMembers.map((crawler) => crawler.slug)));
    steps.push(sourceRelayAdmissionStep(relayMembers.map((crawler) => crawler.slug), { hasRequiredRelay }));
  }

  for (const crawler of group.members) {
    const launchStepId = `crawler-launch-${crawler.slug}`;
    const summaryFile = `/tmp/slug-history-summary-${crawler.slug}.txt`;

    steps.push({
      name: `Launch ${crawler.slug}`,
      id: launchStepId,
      // `always()` prevents one failed launch step from skipping every later
      // launch. The setup sentinel keeps a genuine group bootstrap failure
      // from turning into N copies of the same crawler error.
      if: SOURCE_RELAY_CRAWLER_SLUGS.includes(crawler.slug)
        ? `always() && steps.crawler_group_setup.outcome == 'success' && steps.${SOURCE_RELAY_ADMISSION_STEP_ID}.outcome == 'success'`
        : "always() && steps.crawler_group_setup.outcome == 'success'",
      'continue-on-error': true,
      // HAZARD FIX 1 (SLUG_HISTORY_SUMMARY_FILE) + #3713 root-cause fix: every
      // env value the crawler's runStep/postSteps declared lives here, in the
      // step's own YAML env: map, instead of being text-spliced into the
      // shell body — see buildCrawlerStepEnv().
      env: {
        ...buildCrawlerStepEnv(crawler, summaryFile),
        ...(SOURCE_RELAY_SLUG_SET.has(crawler.slug) ? sourceRelayStepEnv(crawler.slug) : {}),
      },
      run: buildCrawlerLaunchShellBody(crawler, groupIndex, { compact: compactShell, tight: tightShell }),
    });
  }

  for (const crawler of group.members) {
    steps.push({
      name: `Run ${crawler.slug}`,
      id: `crawler-${crawler.slug}`,
      if: 'always()',
      'continue-on-error': true,
      env: buildCrawlerResultStepEnv(crawler, { tightShell }),
      run: buildCrawlerResultShellBody(crawler, groupIndex, { compact: tightShell }),
    });
  }
  steps.push({
    name: 'Aggregate crawler outcomes',
    id: 'crawler_aggregate',
    if: 'always()',
    'continue-on-error': true,
    run: buildCrawlerAggregateShellBody(group.members, groupIndex, { quarantine }),
  });
  steps.push({
    name: 'Commit crawler group data atomically',
    // The token is the job-level `inputs.generation_token || <run_id>-<run_attempt>`,
    // validated by the preflight before any crawl: a malformed explicit value
    // stops the job there, so `crawler_group_setup` never succeeds and this
    // step never runs. An empty input on a manual corpus dispatch therefore
    // publishes under the run's own coordinates, the same grammar the
    // orchestrator uses, instead of forcing the caller to invent a token
    // (#10101 follow-up: `backlog-100-…` crawled for an hour, then exit 43).
    // The aggregate records every member's terminal outcome, but a
    // failed/missing member has no commit descriptor to publish:
    // `--group-batch` therefore publishes only data explicitly produced by
    // successful siblings. Let that bounded commit run even when the aggregate
    // wait outcome is failure, so one failed member does not leave successful
    // siblings stale. Still require a completed aggregate with an explicit
    // success/failure verdict; the finalizer and final group step consume that
    // verdict and keep the group manifest fail-closed.
    // A retryable ref/lease loss is retried in THIS token; exhausting that
    // bounded retry is a real step failure, never a green "next cycle" result.
    if: "always() && steps.crawler_group_setup.outcome == 'success' && steps.crawler_aggregate.outcome == 'success' && (steps.crawler_aggregate.outputs.wait_outcome == 'success' || steps.crawler_aggregate.outputs.wait_outcome == 'failure')",
    run: crawlerGroupBatchCommitRun(groupIndex),
  });
  steps.push(saveCrawlerAiCacheStep(groupName));
  steps.push(translationCacheSaveStep("always() && steps.crawler_group_setup.outcome == 'success'", groupName));
  steps.push(codexAuthBrokerCleanupStep());
  steps.push(...crawlerGenerationTerminalSteps(groupIndex, crawlerGenerationMembers(group)));
  steps.push({
    name: 'Fail crawler group after all member outcomes',
    if: 'always()',
    env: {
      CRAWLER_AGGREGATE_OUTCOME: "\${{ steps.crawler_aggregate.outcome }}",
      CRAWLER_AGGREGATE_SUCCESS: "\${{ steps.crawler_aggregate.outputs.success_count || 'invalid' }}",
      CRAWLER_AGGREGATE_FAILURES: "\${{ steps.crawler_aggregate.outputs.failure_count || 'invalid' }}",
      CRAWLER_AGGREGATE_MISSING: "\${{ steps.crawler_aggregate.outputs.missing_count || 'invalid' }}",
      CRAWLER_AGGREGATE_SYSTEMIC: "\${{ steps.crawler_aggregate.outputs.systemic_count || '0' }}",
      ...(quarantine
        ? { CRAWLER_AGGREGATE_TOLERATED: "\${{ steps.crawler_aggregate.outputs.tolerated_count || '0' }}" }
        : {}),
    },
    run: buildCrawlerAggregateFailureGateShellBody({ quarantine: Boolean(quarantine) }),
  });
  steps.push(liveRunLeaseReleaseStep(groupName));

  return {
    name: `Crawler Group ${String(groupIndex).padStart(2, '0')} (${group.members.length} crawlers)`,
    on: {
      workflow_dispatch: {
        inputs: {
          skip_ai_translation: {
            description: 'Skip AI translation (1=yes, cache only)',
            required: false,
            default: '1',
            type: 'string',
          },
          // The legacy site entry point stays token-required: it is disabled
          // in favour of the corpus artifact (see the header of these files).
          generation_token: {
            description: 'Explicit generation correlation token (shadow only)',
            required: true,
            type: 'string',
          },
          ...runtimeInputs,
        },
      },
    },
    concurrency: {
      group: `jobs-${groupName}`,
      'cancel-in-progress': false,
    },
    permissions: GENERATED_GROUP_PERMISSIONS,
    env: {
      NODE_OPTIONS: '--disable-warning=DEP0040 --disable-warning=DEP0169',
    },
    jobs: {
      [groupName.replace(/-/g, '_')]: {
        'runs-on': 'ubuntu-latest',
        'timeout-minutes': JOB_TIMEOUT_MINUTES,
        ...(relayMembers.length > 0
          ? { permissions: withSourceRelayJobPermissions(GENERATED_GROUP_PERMISSIONS) }
          : {}),
        env: {
          // Job-level env is inherited by every crawler launcher and avoids
          // hundreds of identical step overrides. The receipt CLIs resolve the
          // two relative directories strictly underneath runner-provided RUNNER_TEMP.
          CRAWLER_GENERATION_TOKEN: CRAWLER_GENERATION_TOKEN_EXPR,
          CRAWLER_GENERATION_RECEIPT_DIR: 'crawler-generation/receipts',
          CRAWLER_GROUP_COMMIT_DIR: 'crawler-generation/commit-batch',
          CRAWLER_GROUP_MAX_PARALLEL: String(crawlerGroupMaxParallel(groupIndex)),
          // The reconstructible LLM cache is runner-local and persisted by
          // actions/cache, never by the crawler's git commit path.
          AI_CACHE_PATH: CRAWLER_AI_CACHE_PATH,
          // DATA_PIPELINE_LEASE is enabled by the Firebase bootstrap only for
          // the later commit/push boundary. It does not serialize the crawler
          // work itself; it prevents concurrent groups from exhausting the
          // shared main-ref push retry budget and losing their receipts.
        },
        steps,
      },
    },
  };
}

/**
 * Preserve the shared install command already committed for a group. The
 * command is intentionally read from the generated artifact rather than
 * re-derived from the new membership: adding/removing one crawler must not
 * change dependency lifecycle handling for all of the group's existing
 * siblings. A missing group artifact is a first render and may derive its
 * command from the member requirements instead.
 */
function existingCrawlerGroupInstallCommand(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const document = YAML.parse(fs.readFileSync(filePath, 'utf8'));
  const job = Object.values(document.jobs ?? {})[0];
  const step = job?.steps?.find((candidate) => candidate?.name === 'Install dependencies');
  if (step?.run === 'npm ci' || step?.run === 'npm ci --ignore-scripts') return step.run;
  return null;
}

const GENERATED_MARKER = '# AUTO-GENERATED by scripts/generate-crawler-group-workflows.mjs';
const TRANSLATION_WRITE_BOUNDARY_HEADER = [
  '# This caller deliberately does not set DATA_PIPELINE_LEASE: the',
  '# optional Firebase credential is not a reliable prerequisite for this',
  '# cross-repo publisher. Its write boundary is the isolated `--slice-only`',
  '# path in `scripts/lib/git-commit-data.sh`: it seeds a private index from the',
  '# current `origin/main`, 3-way-merges touched JSON when a crawler advanced the',
  '# remote, and retries the atomic ref push after contention. Concurrent crawler',
  '# writes therefore survive without a Firestore lease in this workflow.',
];

// Il guard decide sulle RIGHE lette, non su `total_count`: per un elenco di run
// filtrato per `status` GitHub restituisce un `total_count` che non coincide con
// le righe (osservato maggiore di zero con zero righe). Confrontarli spegneva la
// traduzione con la coda vuota. Tre regole, tutte nello script generato:
//  - una pagina con meno di `per_page` righe chiude l'elenco;
//  - il conteggio decide solo al TETTO di pagine, dove l'alternativa e' un guard
//    cieco: ultima pagina ammessa piena e `total_count` che dichiara altre righe
//    = troncatura vera (fail-closed); piena ma righe >= `total_count` = elenco
//    completo. Sotto il tetto una pagina piena e' sempre seguita da un'altra
//    lettura, anche se le righe hanno gia' raggiunto il conteggio;
//  - se a elenco concluso `total_count` supera le righe, lo stato viene riletto
//    una seconda volta e si decide sull'unione per `id`: una riga in ritardo
//    entra fra i candidati, un conteggio che non descrive le righe non blocca;
//  - se anche la rilettura dichiara piu' righe di quelle restituite, l'unione
//    non basta a decidere: il guard DIMOSTRA che la coda e' vuota leggendo
//    l'elenco delle run del workflow SENZA filtro di stato (stesso `guard_api`,
//    stesso tetto di pagine). Quell'elenco non ha il conteggio fantasma: il suo
//    `total_count` e' il totale delle run e la paginazione lo rispetta (misurato
//    il 2026-10-04: 236 run nella finestra, 236 righe lette in tre pagine).
//    Una pagina piena non dimostra che la pagina successiva sia priva di una
//    run piu' vecchia ancora in coda, anche quando quella pagina contiene solo
//    run concluse oltre alla corrente: sotto il tetto si legge sempre la pagina
//    seguente. La prova chiude in due soli casi, entrambi con le righe DISTINTE
//    lette che coprono il `total_count` minimo visto: (a) una pagina corta, cioè
//    elenco finito; (b) al tetto, l'ultima pagina piena che chiude esattamente
//    l'elenco. Il minimo, non l'ultimo: una run creata fra due letture alza il
//    conteggio delle pagine seguenti ma e' piu' recente della corrente, e le
//    righe gia' lette restano complete. Una pagina corta con meno righe distinte
//    del conteggio e' un elenco incoerente (`workflow_runs_unfiltered_incomplete`)
//    e al tetto righe sotto il conteggio sono una coda piu' lunga di quella
//    leggibile (`workflow_runs_queue_unproven`): fail-closed in entrambi i casi.
//    Perche' la fine dell'elenco arrivi sempre, l'elenco e' limitato alle run
//    create negli ultimi TRANSLATE_QUEUE_GUARD_RUN_LIFETIME_DAYS giorni: GitHub
//    annulla una run dopo 35 giorni, coda compresa, quindi una run piu' vecchia
//    non puo' essere viva. Senza il limite l'elenco cresce con ogni run (265 al
//    2026-10-04) e oltre il tetto la prova fallirebbe per sempre: la traduzione
//    spenta di nuovo, per un altro motivo. Il tetto della prova e'
//    TRANSLATE_QUEUE_GUARD_PROOF_MAX_PAGES. Il confronto conteggio/righe decide
//    solo sull'elenco senza filtro: sugli elenchi per stato (conteggio fantasma,
//    run del corpus 37122259464 e 37101329262) spegneva la traduzione in 13 run
//    su 14.
// `active_runs` porta poi una riga per run (l'ultima lettura): gli stati sono
// letti in sequenza e una run che cambia stato a meta' scansione non deve
// contare sia come in attesa sia come pesante attivo.
const TRANSLATE_QUEUE_GUARD_PAGE_SIZE = 100;
const TRANSLATE_QUEUE_GUARD_MAX_PAGES = 3;
// Vita massima di una run di GitHub Actions, coda compresa (limite documentato
// di GitHub: una run viene annullata dopo 35 giorni).
const TRANSLATE_QUEUE_GUARD_RUN_LIFETIME_DAYS = 35;
// Pagine dell'elenco senza filtro lette dalla prova: 500 run in 35 giorni sono
// oltre il doppio del ritmo misurato (236 run nei 35 giorni al 2026-10-04, 6,7
// al giorno).
const TRANSLATE_QUEUE_GUARD_PROOF_MAX_PAGES = 5;
const TRANSLATE_QUEUE_GUARD_BLIND_STEP_NAME = 'Fail the run when the queue guard was blind';
const TRANSLATE_QUEUE_GUARD_BLIND_TITLE =
  'translate-pending: guard di coda cieco (guard_error) — nessuna traduzione eseguita';

function translatePendingQueueGuardJob() {
  return {
    'runs-on': 'ubuntu-latest',
    'timeout-minutes': 5,
    permissions: { actions: 'read' },
    outputs: {
      run: '${{ steps.translate_queue_guard.outputs.run }}',
      guard_error: '${{ steps.translate_queue_guard.outputs.guard_error }}',
    },
    steps: [{
      name: 'Skip duplicate queued translation run',
      id: 'translate_queue_guard',
      env: {
        GH_TOKEN: '${{ github.token }}',
        GITHUB_REPOSITORY: '${{ github.repository }}',
        GITHUB_RUN_ID: '${{ github.run_id }}',
        GITHUB_EVENT_NAME: '${{ github.event_name }}',
        TRANSLATION_MANUAL_OVERRIDE: '${{ env.TRANSLATION_MANUAL_OVERRIDE }}',
      },
      run: [
        'set -euo pipefail',
        'fail_closed() {',
        '  local reason="${1:-unknown}"',
        '  local detail="${2:-}"',
        '  echo "::warning::translate-pending queue guard could not inspect GitHub Actions (${reason}${detail:+; ${detail}}); skipping the heavy run to keep the queue bounded."',
        '  {',
        '    echo "run=false"',
        '    echo "waiting_runs=-1"',
        '    echo "guard_error=${reason}"',
        '  } >> "$GITHUB_OUTPUT"',
        '  exit 0',
        '}',
        'if [ "$GITHUB_EVENT_NAME" = "workflow_dispatch" ] && [ "$TRANSLATION_MANUAL_OVERRIDE" = "true" ]; then',
        '  echo "::warning::translate-pending manual workflow_dispatch input detected; bypassing the duplicate guard by request."',
        '  {',
        '    echo "run=true"',
        '    echo "waiting_runs=0"',
        '    echo "guard_error="',
        '  } >> "$GITHUB_OUTPUT"',
        '  exit 0',
        'fi',
        'guard_started_at=$SECONDS',
        'api_timeout_seconds=15',
        'api_retry_limit=3',
        'api_retry_delay_seconds=1',
        'guard_total_timeout_seconds=120',
        'guard_api() {',
        '  local attempt=1',
        '  local response',
        '  while :; do',
        '    remaining_seconds=$((guard_total_timeout_seconds - (SECONDS - guard_started_at)))',
        '    if [ "$remaining_seconds" -le 0 ]; then return 124; fi',
        '    call_timeout_seconds="$api_timeout_seconds"',
        '    if [ "$call_timeout_seconds" -gt "$remaining_seconds" ]; then call_timeout_seconds="$remaining_seconds"; fi',
        '    if response="$(timeout --kill-after=0s "${call_timeout_seconds}s" gh api "$@" 2>/dev/null)"; then',
        '      printf "%s" "$response"',
        '      return 0',
        '    fi',
        '    if [ "$attempt" -ge "$api_retry_limit" ]; then return 1; fi',
        '    attempt=$((attempt + 1))',
        '    sleep "$api_retry_delay_seconds"',
        '  done',
        '}',
        `status_page_size=${TRANSLATE_QUEUE_GUARD_PAGE_SIZE}`,
        `status_page_limit=${TRANSLATE_QUEUE_GUARD_MAX_PAGES}`,
        `proof_page_limit=${TRANSLATE_QUEUE_GUARD_PROOF_MAX_PAGES}`,
        `run_lifetime_days=${TRANSLATE_QUEUE_GUARD_RUN_LIFETIME_DAYS}`,
        'confirm_read_delay_seconds=1',
        'dedupe_rows_by_id=\'group_by(.id) | map(.[-1]) | .[]\'',
        '# Reads every page of one status into status_rows / status_rows_read /',
        '# status_total_count. Called directly (never in a subshell) so fail_closed',
        '# ends the step. A short page ends the list. total_count is consulted only',
        '# at the page ceiling: a full last page is a truncated list only when GitHub',
        '# declares more rows than were read.',
        'read_status_rows() {',
        '  local run_status="$1"',
        '  local status_page=1',
        '  local runs_path status_json status_returned_count status_runs',
        '  status_rows=""',
        '  status_rows_read=0',
        '  status_total_count=0',
        '  while :; do',
        '    runs_path="repos/${GITHUB_REPOSITORY}/actions/workflows/translate-pending.yml/runs?per_page=${status_page_size}&page=${status_page}&status=${run_status}"',
        '    if ! status_json="$(guard_api "$runs_path")"; then fail_closed "workflow_runs_${run_status}"; fi',
        '    if ! printf "%s" "$status_json" | jq -e \'type == "object" and ((.total_count | type) == "number") and (.total_count >= 0) and (.total_count == (.total_count | floor)) and (.workflow_runs | type) == "array" and all(.workflow_runs[]; (.id != null) and ((.created_at | type) == "string") and ((.status | type) == "string"))\' >/dev/null; then fail_closed "workflow_runs_${run_status}_payload"; fi',
        '    status_total_count="$(printf "%s" "$status_json" | jq -r \'.total_count\')"',
        '    status_returned_count="$(printf "%s" "$status_json" | jq -r \'.workflow_runs | length\')"',
        '    if ! status_runs="$(printf "%s" "$status_json" | jq -c \'.workflow_runs[]\')"; then fail_closed "workflow_runs_${run_status}_rows"; fi',
        '    if [ -n "$status_runs" ]; then status_rows="${status_rows}${status_rows:+$\'\\n\'}${status_runs}"; fi',
        '    status_rows_read=$((status_rows_read + status_returned_count))',
        '    if [ "$status_returned_count" -lt "$status_page_size" ]; then break; fi',
        '    if [ "$status_page" -ge "$status_page_limit" ]; then',
        '      if [ "$status_rows_read" -ge "$status_total_count" ]; then break; fi',
        '      fail_closed "workflow_runs_${run_status}_truncated" "total_count=${status_total_count}, rows=${status_rows_read}, pages=${status_page}"',
        '    fi',
        '    status_page=$((status_page + 1))',
        '  done',
        '}',
        '# Proves the queue on the run list of this workflow WITHOUT a status filter,',
        '# limited to the runs created in the last run_lifetime_days days: GitHub',
        '# cancels a run after 35 days, queue included, so an older run cannot be',
        '# alive, and the bound keeps the short final page reachable as the list grows',
        '# (why, and the closing criterion: see the comment above its call).',
        '# Called directly (never in a subshell) so fail_closed ends the step; reads',
        '# go through guard_api, so they share the one time budget.',
        'prove_queue_beyond_union() {',
        '  local proof_page=1',
        '  local runs_path proof_json proof_returned_count proof_page_unfinished proof_criterion known_ids proof_unfinished_count proof_new_ids proof_since proof_page_total proof_page_ids proof_seen_count',
        '  local proof_unfinished=""',
        '  local proof_ids=""',
        '  local proof_min_total=-1',
        '  if ! proof_since="$(jq -rn --argjson days "$run_lifetime_days" \'(now - ($days * 86400)) | strftime("%Y-%m-%d")\')"; then fail_closed "workflow_runs_unfiltered_window" "${queue_proof_reasons}"; fi',
        '  if [ -z "$proof_since" ]; then fail_closed "workflow_runs_unfiltered_window" "${queue_proof_reasons}"; fi',
        '  while :; do',
        '    runs_path="repos/${GITHUB_REPOSITORY}/actions/workflows/translate-pending.yml/runs?per_page=${status_page_size}&page=${proof_page}&created=%3E%3D${proof_since}"',
        '    if ! proof_json="$(guard_api "$runs_path")"; then fail_closed "workflow_runs_unfiltered" "${queue_proof_reasons}; page=${proof_page}"; fi',
        '    if ! printf "%s" "$proof_json" | jq -e \'type == "object" and ((.total_count | type) == "number") and (.total_count >= 0) and (.total_count == (.total_count | floor)) and (.workflow_runs | type) == "array" and all(.workflow_runs[]; (.id != null) and ((.created_at | type) == "string") and ((.status | type) == "string"))\' >/dev/null; then fail_closed "workflow_runs_unfiltered_payload" "${queue_proof_reasons}; page=${proof_page}"; fi',
        '    proof_returned_count="$(printf "%s" "$proof_json" | jq -r \'.workflow_runs | length\')"',
        '    proof_page_total="$(printf "%s" "$proof_json" | jq -r \'.total_count\')"',
        '    if [ "$proof_min_total" -lt 0 ] || [ "$proof_page_total" -lt "$proof_min_total" ]; then proof_min_total="$proof_page_total"; fi',
        '    if ! proof_page_ids="$(printf "%s" "$proof_json" | jq -r \'.workflow_runs[] | .id | tostring\')"; then fail_closed "workflow_runs_unfiltered_rows" "${queue_proof_reasons}; page=${proof_page}"; fi',
        '    if [ -n "$proof_page_ids" ]; then proof_ids="${proof_ids}${proof_ids:+$\'\\n\'}${proof_page_ids}"; fi',
        '    proof_seen_count="$(printf "%s\\n" "$proof_ids" | awk \'NF && !seen[$0]++ {count++} END {print count + 0}\')"',
        '    if ! proof_page_unfinished="$(printf "%s" "$proof_json" | jq -c \'.workflow_runs[] | select(.status != "completed")\')"; then fail_closed "workflow_runs_unfiltered_rows" "${queue_proof_reasons}; page=${proof_page}"; fi',
        '    if [ -n "$proof_page_unfinished" ]; then proof_unfinished="${proof_unfinished}${proof_unfinished:+$\'\\n\'}${proof_page_unfinished}"; fi',
        '    if [ "$proof_returned_count" -lt "$status_page_size" ]; then',
        '      if [ "$proof_seen_count" -lt "$proof_min_total" ]; then fail_closed "workflow_runs_unfiltered_incomplete" "${queue_proof_reasons}; unfiltered rows=${proof_seen_count} total_count=${proof_min_total} since ${proof_since}, short page ${proof_page} before the end of the list"; fi',
        '      proof_criterion="a (page ${proof_page} has ${proof_returned_count} row(s) and ends the list of runs created since ${proof_since}; ${proof_seen_count} distinct row(s) cover total_count=${proof_min_total})"',
        '      break',
        '    fi',
        '    if [ "$proof_page" -ge "$proof_page_limit" ]; then',
        '      if [ "$proof_seen_count" -lt "$proof_min_total" ]; then fail_closed "workflow_runs_queue_unproven" "${queue_proof_reasons}; unfiltered pages=${proof_page} since ${proof_since}, rows=${proof_seen_count} total_count=${proof_min_total}, no short final page"; fi',
        '      proof_criterion="b (page ${proof_page} is full and is the page ceiling; ${proof_seen_count} distinct row(s) cover total_count=${proof_min_total} of the runs created since ${proof_since})"',
        '      break',
        '    fi',
        '    proof_page=$((proof_page + 1))',
        '  done',
        '  if ! known_ids="$(printf "%s\\n" "$active_runs" | jq -cs \'[.[] | .id | tostring] | unique\')"; then fail_closed "workflow_runs_unfiltered_union"; fi',
        '  if ! proof_unfinished_count="$(printf "%s\\n" "$proof_unfinished" | jq -rs --arg current "$GITHUB_RUN_ID" \'[.[] | .id | tostring | select(. != $current)] | unique | length\')"; then fail_closed "workflow_runs_unfiltered_union"; fi',
        '  if ! proof_new_ids="$(printf "%s\\n" "$proof_unfinished" | jq -rs --arg current "$GITHUB_RUN_ID" --argjson known "$known_ids" \'[.[] | .id | tostring | select(. != $current)] | unique | map(select(. as $id | $known | any(.[]; . == $id) | not)) | .[:10] | join(",")\')"; then fail_closed "workflow_runs_unfiltered_union"; fi',
        '  if [ -n "$proof_unfinished" ]; then active_runs="${active_runs}${active_runs:+$\'\\n\'}${proof_unfinished}"; fi',
        '  echo "::notice::translate-pending queue guard: count still above rows after the confirm read (${queue_proof_reasons}); the unfiltered run list proves the queue by criterion ${proof_criterion}; ${proof_unfinished_count} unfinished run(s) besides the current one, new vs the per-status reads: ${proof_new_ids:-none}."',
        '}',
        'queue_proof_reasons=""',
        'active_runs=""',
        'for run_status in queued pending waiting requested in_progress; do',
        '  read_status_rows "$run_status"',
        '  # total_count above the rows after a short page is NOT a truncation and must',
        '  # not fail closed: GitHub reports it with an empty queue (corpus runs',
        '  # 37122259464 and 37101329262, 2026-10-03: total_count > 0 with zero rows),',
        '  # and that comparison kept translation off for 13 runs out of 14. A short',
        '  # page ends the list. What a single read cannot rule out is a row listed',
        '  # late, so the status is read a second time and the decision is taken on the',
        '  # union of both reads. The invariant against two heavy jobs in parallel is',
        '  # the jobs-data-pipeline mutex on the translate job, not this guard, which',
        '  # only keeps the queue short.',
        '  if [ "$status_rows_read" -lt "$status_total_count" ]; then',
        '    first_rows="$status_rows"',
        '    first_rows_read="$status_rows_read"',
        '    first_total_count="$status_total_count"',
        '    sleep "$confirm_read_delay_seconds"',
        '    read_status_rows "$run_status"',
        '    if ! status_rows="$(printf "%s\\n%s\\n" "$first_rows" "$status_rows" | jq -cs "$dedupe_rows_by_id")"; then fail_closed "workflow_runs_${run_status}_union"; fi',
        '    union_rows="$(printf "%s\\n" "$status_rows" | awk \'NF {count++} END {print count + 0}\')"',
        '    echo "::notice::translate-pending queue guard: ${run_status} total_count=${first_total_count} but rows=${first_rows_read}; confirm read total_count=${status_total_count}, rows=${status_rows_read}; deciding on the union of both reads (${union_rows} row(s))."',
        '    if [ "$status_rows_read" -lt "$status_total_count" ]; then queue_proof_reasons="${queue_proof_reasons}${queue_proof_reasons:+, }${run_status} total_count=${status_total_count} rows=${status_rows_read}"; fi',
        '  fi',
        '  if [ -n "$status_rows" ]; then active_runs="${active_runs}${active_runs:+$\'\\n\'}${status_rows}"; fi',
        'done',
        '# A count still above the rows after the confirm read has two readings.',
        '# (1) Phantom count, measured: a status-filtered list declares runs it never',
        '#     returns (corpus runs 37122259464 and 37101329262, 2026-10-03:',
        '#     total_count > 0 with zero rows, for days). Failing closed on the count',
        '#     there is the incident: translation stayed off for 13 runs out of 14.',
        '# (2) Rows really missing, never observed: an older waiting run left out of',
        '#     the list, which deciding on the union would let the current run jump.',
        '# The union alone cannot tell them apart, so the queue is PROVEN on a source',
        '# without the phantom count: the run list of this workflow with no status',
        '# filter (its total_count is the total of the runs and pagination honours',
        '# it). Its unfinished rows join active_runs (the dedupe below keeps one row',
        '# per id). A full page cannot rule out an older waiting run on the next',
        '# page, even if all rows there except the current one are completed, so',
        '# below the ceiling the next page is always read. The proof closes on a',
        '# short page or on a full page at the ceiling, and in both cases only when',
        '# the distinct rows read cover the lowest total_count seen (a run created',
        '# between two reads raises the later counts, is newer than the current run',
        '# and leaves the rows already read complete). Fewer distinct rows than the',
        '# count on a short page is an incoherent list, and at the ceiling a queue',
        '# longer than the guard can read: fail closed. Called once per guard run,',
        '# however many statuses disagree, and only then.',
        'if [ -n "$queue_proof_reasons" ]; then prove_queue_beyond_union; fi',
        '# One row per run, latest read wins: statuses are read in sequence, so a run',
        '# that moved from queued to in_progress mid-scan was listed twice and would',
        '# count both as waiting and as an active heavy run.',
        'if ! active_runs="$(printf "%s\\n" "$active_runs" | jq -cs "$dedupe_rows_by_id")"; then fail_closed "active_runs_dedupe"; fi',
        'current_run_path="repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"',
        'if ! current_run_json="$(guard_api "$current_run_path")"; then fail_closed "current_run"; fi',
        'if ! printf "%s" "$current_run_json" | jq -e --arg current "$GITHUB_RUN_ID" \'type == "object" and ((.id | tostring) == $current) and ((.created_at | type) == "string")\' >/dev/null; then fail_closed "current_run_payload"; fi',
        'if ! current_created_at="$(printf "%s" "$current_run_json" | jq -r \'.created_at // empty\')"; then fail_closed "current_run_created_at"; fi',
        'if [ -z "$current_created_at" ]; then fail_closed "current_run_created_at"; fi',
        'if ! waiting_candidates="$(printf "%s\\n" "$active_runs" | jq -rs --arg current "$GITHUB_RUN_ID" \'[.[] | select((.id | tostring) != $current) | select(.status == "queued" or .status == "pending" or .status == "waiting" or .status == "requested")] | .[] | [.created_at, .id] | @tsv\')"; then fail_closed "waiting_candidates"; fi',
        'if ! in_progress_ids="$(printf "%s\\n" "$active_runs" | jq -rs --arg current "$GITHUB_RUN_ID" \'[.[] | select((.id | tostring) != $current and .status == "in_progress") | .id] | .[]\')"; then fail_closed "in_progress_runs"; fi',
        'in_progress_count="$(printf "%s\\n" "$in_progress_ids" | awk \'NF {count++} END {print count + 0}\')"',
        'if [ "$in_progress_count" -gt 20 ]; then fail_closed "in_progress_runs_bound"; fi',
        'active_heavy_runs=0',
        'while IFS= read -r run_id; do',
        '  [ -z "$run_id" ] && continue',
        '  if ! run_created_at="$(printf "%s\\n" "$active_runs" | jq -rs --arg run_id "$run_id" \'[.[] | select((.id | tostring) == $run_id) | .created_at][0] // empty\')"; then fail_closed "in_progress_run_created_at"; fi',
        '  if [ -z "$run_created_at" ]; then fail_closed "in_progress_run_created_at"; fi',
        '  jobs_path="repos/${GITHUB_REPOSITORY}/actions/runs/${run_id}/jobs?per_page=100"',
        '  if ! jobs_json="$(guard_api "$jobs_path")"; then fail_closed "jobs_${run_id}"; fi',
        '  if ! printf "%s" "$jobs_json" | jq -e \'type == "object" and (.jobs | type) == "array"\' >/dev/null; then fail_closed "jobs_${run_id}_payload"; fi',
        '  if ! translate_status="$(printf "%s" "$jobs_json" | jq -r \'[.jobs[] | select(.name == "translate") | .status][0] // empty\')"; then fail_closed "jobs_${run_id}_translate"; fi',
        '  if ! guard_status="$(printf "%s" "$jobs_json" | jq -r \'[.jobs[] | select(.name == "translate_queue_guard") | .status][0] // empty\')"; then fail_closed "jobs_${run_id}_guard"; fi',
        '  case "$translate_status" in',
        '    queued|pending|waiting|requested)',
        '      waiting_candidates="${waiting_candidates}${waiting_candidates:+$\'\\n\'}${run_created_at} ${run_id}"',
        '      ;;',
        '    in_progress)',
        '      active_heavy_runs=$((active_heavy_runs + 1))',
        '      ;;',
        '    "")',
        '      case "$guard_status" in',
        '        queued|pending|waiting|requested|in_progress)',
        '          waiting_candidates="${waiting_candidates}${waiting_candidates:+$\'\\n\'}${run_created_at} ${run_id}"',
        '          ;;',
        '      esac',
        '      ;;',
        '  esac',
        'done <<< "$in_progress_ids"',
        'waiting_candidates="${waiting_candidates}${waiting_candidates:+$\'\\n\'}${current_created_at} ${GITHUB_RUN_ID}"',
        'candidate_count="$(printf "%s\\n" "$waiting_candidates" | awk \'NF {count++} END {print count + 0}\')"',
        'oldest_candidate="$(printf "%s\\n" "$waiting_candidates" | LC_ALL=C sort -k1,1 -k2,2n | awk \'NR == 1 { first=$0 } END { print first }\')"',
        'oldest_run_id="$(printf "%s\\n" "$oldest_candidate" | awk \'{print $2}\')"',
        'if [ -z "$oldest_run_id" ]; then fail_closed "oldest_run"; fi',
        'other_waiting=$((candidate_count - 1))',
        'if [ "$oldest_run_id" = "$GITHUB_RUN_ID" ]; then',
        '  echo "✅ translate-pending queue guard admits the oldest waiting run; ${active_heavy_runs} heavy run(s) currently active and ${other_waiting} waiting behind it."',
        '  {',
        '    echo "run=true"',
        '    echo "waiting_runs=$other_waiting"',
        '    echo "guard_error="',
        '  } >> "$GITHUB_OUTPUT"',
        'else',
        '  echo "::warning::translate-pending queue guard found older run ${oldest_run_id}; skipping this duplicate. The oldest run will process the backlog."',
        '  {',
        '    echo "run=false"',
        '    echo "waiting_runs=$other_waiting"',
        '    echo "guard_error="',
        '  } >> "$GITHUB_OUTPUT"',
        'fi',
      ].join('\n'),
    }, {
      // Un guard cieco salta il job pesante (fail-closed sulla coda) ma non
      // deve piu' chiudere la run in verde: senza questo step 13 run su 14
      // risultavano `success` senza tradurre nulla. Il job fallisce, `translate`
      // resta saltato perche' la sua dipendenza non e' riuscita, e la run rossa
      // viene raccolta dallo scanner delle run fallite. Un duplicato legittimo
      // (run piu' vecchia in coda) lascia `guard_error` vuoto e resta verde.
      name: TRANSLATE_QUEUE_GUARD_BLIND_STEP_NAME,
      if: "steps.translate_queue_guard.outputs.guard_error != ''",
      env: {
        GUARD_ERROR: '${{ steps.translate_queue_guard.outputs.guard_error }}',
      },
      run: [
        'set -euo pipefail',
        `echo "::error::${TRANSLATE_QUEUE_GUARD_BLIND_TITLE}. Il guard della coda non ha potuto decidere (guard_error=\${GUARD_ERROR}): il job translate resta saltato e questa run non ha tradotto nulla."`,
        'exit 1',
      ].join('\n'),
    }],
  };
}

/**
 * Carry over a hand-written comment block sitting ABOVE the AUTO-GENERATED
 * marker of the file being overwritten.
 *
 * crawler-group-23.yml on main has a 30-line header explaining that the group
 * is disabled and dispatched cross-repo to frontaliere-articles instead (the
 * execution pilot). The generator used to drop it on every re-run, and the
 * header itself says so — "would silently drop this header ... Re-add this
 * header by hand if that happens". That is the same defect as #6482 seen from
 * the other side: a regeneration that is not surgical, so the artefact and the
 * generator drift apart and the artefact gets hand-maintained.
 *
 * Everything from the marker down is still regenerated from scratch, so this
 * cannot be used to smuggle body edits past the generator — only to keep the
 * "why is this file special" note attached to the file it describes.
 *
 * Only a leading run of comment/blank lines qualifies: anything else means the
 * file is not shaped the way we think, and we leave it out rather than splice
 * unknown text into a workflow.
 */
export function extractManualPreamble(existingText) {
  if (!existingText) return '';
  const markerAt = existingText.indexOf(GENERATED_MARKER);
  if (markerAt <= 0) return '';
  const prefix = existingText.slice(0, markerAt);
  const lines = prefix.split('\n');
  // The last element is the empty string before the marker's own line start.
  if (lines[lines.length - 1] !== '') return '';
  if (!lines.slice(0, -1).every((l) => l.trim() === '' || l.trimStart().startsWith('#'))) return '';
  return prefix;
}

function workflowHeaderComment(groupIndex, group) {
  const members = group.members.map((m) => `${m.slug} (~${Math.round(m.durationMs / 60000)}min)`).join(', ');
  const wallClockMin = Math.round(group.wallClockMs / 60000);
  return [
    `# AUTO-GENERATED by scripts/generate-crawler-group-workflows.mjs — DO NOT EDIT BY HAND.`,
    `# Re-run the generator after adding/removing/renaming a crawler.`,
    `#`,
    `# Group ${String(groupIndex).padStart(2, '0')}: ${group.members.length} crawlers, estimated wall-clock ~${wallClockMin}min`,
    `# (bounded by the slowest member; estimate from historical averages — actual`,
    `# runs can vary). Members: ${members}`,
  ].join('\n');
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Profilo comune dei job crawler eseguiti dal corpus.
 *
 * actions/checkout abilita il partial clone (`blob:none`) quando riceve uno
 * sparse-checkout. Il runner scarica quindi i bucket crawler necessari, non il
 * tarball codeload dell'intero sito che esauriva il timeout prima della logica.
 */
export function crossRepoCrawlerSparsePatterns({ bucketsPath = CHECKOUT_BUCKETS_PATH } = {}) {
  const table = loadJson(bucketsPath);
  const excluded = table.buckets
    .map((bucket) => bucket.id)
    .filter((id) => CROSS_REPO_SAFE_EXCLUDED_BUCKETS.has(id));
  return [
    '/*',
    ...excluded.map((id) => `!/${id}`),
    ...CROSS_REPO_REQUIRED_BASELINE_PATHS.map((id) => `/${id}`),
  ];
}

const SITE_RUNTIME_PATH_RE = /\b(?:scripts\/[A-Za-z0-9._/-]+\.(?:cjs|js|json|jsonc|mjs|sh|ts|yaml|yml)|functions\/src\/githubApiHeaders\.js|build-plugins\/shared\/cantonResolvers\.mjs|data\/canton-url-slugs\.json)\b/g;
const CORPUS_OBSERVER_RUNTIME_TARGETS = new Set(
  CORPUS_OBSERVER_FILES.map(({ target }) => target).filter((target) => target.startsWith('scripts/')),
);

/**
 * Estrae il confine runtime del sito citato dagli artifact e lo valida prima
 * della pubblicazione. Il corpus puo' quindi allowlistare path esatti dal
 * contratto, mentre un typo nuovo fallisce nel repo che possiede quei file.
 *
 * @param {string[]} artifactContents
 * @param {{repoRoot?: string}} [options]
 */
export function collectSiteRuntimePaths(artifactContents, { repoRoot = REPO_ROOT } = {}) {
  const runtimePaths = [...new Set([
    ...CRAWLER_GENERATION_RUNTIME_PATHS,
    ...artifactContents.flatMap((content) =>
      [...content.matchAll(SITE_RUNTIME_PATH_RE)].map((match) => match[0]),
    ),
  ])].filter((runtimePath) => !CORPUS_OBSERVER_RUNTIME_TARGETS.has(runtimePath)).sort();
  const missing = runtimePaths.filter((runtimePath) =>
    !fs.existsSync(path.join(repoRoot, runtimePath)),
  );
  if (missing.length > 0) {
    throw new Error(`cross-repo artifact cites missing site runtime path(s): ${missing.join(', ')}`);
  }
  return runtimePaths;
}

const OBSERVER_WORKFLOW_SOURCE = 'observers/workflows/crawler-generation-observer-shadow.yml';
const OBSERVER_SPARSE_CHECKOUT_PATHS = Object.freeze([
  ...CRAWLER_GENERATION_OBSERVER_RUNTIME_PATHS,
  'scripts/ci/crawler-generation-roster.json',
].sort());

/** Generate every immutable observer checkout from the declared import closure. */
function renderObserverSparseCheckouts(workflowText) {
  const lines = workflowText.split('\n');
  const checkoutStarts = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (/^[ \t]*- name: Checkout immutable site observer runtime$/.test(lines[index])) {
      checkoutStarts.push(index);
    }
  }
  if (checkoutStarts.length === 0) {
    throw new Error('observer workflow has no immutable site runtime checkout to generate');
  }

  for (const start of checkoutStarts.reverse()) {
    const stepIndent = lines[start].match(/^[ \t]*/)?.[0].length ?? 0;
    let stepEnd = start + 1;
    while (stepEnd < lines.length) {
      const line = lines[stepEnd];
      if (line.trim()) {
        const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
        if (indent < stepIndent || (indent === stepIndent && /^-[ \t]/.test(line.slice(indent)))) break;
      }
      stepEnd += 1;
    }

    const sparseIndexes = [];
    for (let index = start + 1; index < stepEnd; index += 1) {
      if (/^[ \t]*sparse-checkout:[ \t]*\|-[ \t]*$/.test(lines[index])) sparseIndexes.push(index);
    }
    if (sparseIndexes.length !== 1) {
      throw new Error('observer runtime checkout must have exactly one literal sparse-checkout block');
    }
    const sparseIndex = sparseIndexes[0];
    const propertyIndent = lines[sparseIndex].match(/^[ \t]*/)?.[0].length ?? 0;
    let blockEnd = sparseIndex + 1;
    while (blockEnd < stepEnd) {
      const line = lines[blockEnd];
      if (line.trim()) {
        const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
        if (indent <= propertyIndent) break;
      }
      blockEnd += 1;
    }
    const firstValue = lines.slice(sparseIndex + 1, blockEnd).find((line) => line.trim());
    const valueIndent = firstValue
      ? firstValue.match(/^[ \t]*/)?.[0].length ?? propertyIndent + 2
      : propertyIndent + 2;
    lines.splice(
      sparseIndex + 1,
      blockEnd - sparseIndex - 1,
      ...OBSERVER_SPARSE_CHECKOUT_PATHS.map((runtimePath) => `${' '.repeat(valueIndent)}/${runtimePath}`),
    );
  }

  return lines.join('\n');
}

function normalizedCrawlerStep(step) {
  const copy = structuredClone(step);
  const env = Object.fromEntries(
    Object.entries(copy.env ?? {})
      .filter(([key]) => key !== 'GH_TOKEN')
      .map(([key, value]) => [key, normalizeCrawlerInputReferences(value)]),
  );
  copy.env = env;
  return copy;
}

function crawlerLogicWorkflowName(nn) {
  return `Crawler Group ${nn} logic (reusable workflow)`;
}

function logicPreamble(existingText, nn) {
  const bodyAt = existingText?.search(/^(?:name:\s*Crawler Group \d+ logic.*|on:)\s*$/m) ?? -1;
  if (bodyAt >= 0) return existingText.slice(0, bodyAt);
  return [
    `# Crawler Group ${nn} logic — generated source for corpus execution.`,
    '# AUTO-GENERATED job body: edit scripts/generate-crawler-group-workflows.mjs.',
    '',
  ].join('\n');
}

function localRemoteConfigStep() {
  return {
    name: 'Load secrets from Remote Config',
    env: { GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}' },
    run: 'node scripts/load-rc-env.mjs\necho "GH_TOKEN=$GH_TOKEN" >> "$GITHUB_ENV"',
  };
}

function logicRemoteConfigStep() {
  return { name: 'Load secrets from Remote Config', run: 'node scripts/load-rc-env.mjs' };
}

function logicWorkdayEgressStateStep() {
  return {
    name: 'Configure shared Workday egress state',
    shell: 'bash',
    run: 'echo "WORKDAY_EGRESS_STATE_DIR=$RUNNER_TEMP/crawler-generation/workday-egress" >> "$GITHUB_ENV"',
  };
}

// #7091 — see scripts/check-crawler-group-live-run.mjs. Each entry point
// checks the OTHER one: the generated (workflow_dispatch) side checks the
// live corpus repo, the logic (workflow_call) side checks this repo's own
// disabled manual entry point.
function liveRunGuardStep(groupName) {
  return {
    name: 'Guard: refuse a concurrent run of the other entry point',
    run: `node scripts/check-crawler-group-live-run.mjs ${groupName}.yml`,
  };
}

function liveRunLeaseReleaseStep(groupName) {
  return {
    name: 'Release cross-entry crawler live-run lease',
    if: "always() && env.CRAWLER_GROUP_LIVE_LEASE_OWNED == '1'",
    'continue-on-error': true,
    run: `node scripts/check-crawler-group-live-run.mjs ${groupName}.yml --release`,
  };
}

function logicLiveRunGuardStep(groupName) {
  return {
    name: 'Guard: refuse a concurrent run of the other entry point',
    run: `node scripts/check-crawler-group-live-run.mjs ${groupName}.yml --repo ${SITE_REPOSITORY} --token-env GITHUB_PAT`,
  };
}

function logicWriteAuthStep(members) {
  return {
    name: 'Bootstrap write auth for frontaliere-si-o-no (GITHUB_PAT from Remote Config)',
    run: [
      'if [ -z "${GITHUB_PAT:-}" ]; then',
      `  echo "::error::GITHUB_PAT missing from Remote Config (RC_TO_ENV in scripts/load-rc-env.mjs) — cannot push crawler data to valerielinc-ops/frontaliere-si-o-no or file crawler-failure issues there. Aborting before any crawler runs so this fails loud, not as ${members} silent push failures."`,
      '  exit 1',
      'fi',
      'git remote set-url origin "https://x-access-token:${GITHUB_PAT}@github.com/valerielinc-ops/frontaliere-si-o-no.git"',
      'echo "GH_TOKEN=${GITHUB_PAT}" >> "$GITHUB_ENV"',
      'echo "GH_REPO=valerielinc-ops/frontaliere-si-o-no" >> "$GITHUB_ENV"',
    ].join('\n'),
  };
}

function compactCrawlerLogicShells(logicText, groupIndex, memberSpecs, { tight = false } = {}) {
  const logic = YAML.parse(logicText);
  const job = Object.values(logic.jobs ?? {})[0];
  if (!job?.steps || !Array.isArray(memberSpecs)) {
    throw new Error(`crawler-group-${groupIndex}: cannot compact missing member shell specs`);
  }
  for (const crawler of memberSpecs) {
    const step = job.steps.find((candidate) => candidate?.id === `crawler-launch-${crawler.slug}`);
    if (!step) throw new Error(`crawler-group-${groupIndex}: missing launcher for ${crawler.slug}`);
    step.run = normalizeCrawlerInputReferences(
      buildCrawlerLaunchShellBody(crawler, groupIndex, { compact: true, tight }),
    );
    const result = job.steps.find((candidate) => candidate?.id === `crawler-${crawler.slug}`);
    if (!result) throw new Error(`crawler-group-${groupIndex}: missing result waiter for ${crawler.slug}`);
    result.env = {
      ...(result.env ?? {}),
      ...buildCrawlerResultStepEnv(crawler, { tightShell: true }),
    };
    result.run = buildCrawlerResultShellBody(crawler, groupIndex, { compact: true });
  }
  return YAML.stringify(logic, { lineWidth: 0 });
}

/** Deriva il workflow_call completo dalla stessa resa locale del generatore. */
export function buildCrawlerLogicWorkflow(generatedWorkflowText, {
  groupIndex,
  existingText = '',
} = {}) {
  const nn = String(groupIndex).padStart(2, '0');
  const workflow = YAML.parse(generatedWorkflowText);
  const job = Object.values(workflow.jobs ?? {})[0];
  if (!job?.steps) throw new Error(`crawler-group-${nn}: generated job missing`);
  const members = job.steps.filter(isCrawlerLaunchStep).length;

  const logicInputs = structuredClone(workflow.on.workflow_dispatch.inputs);
  // The cross-repo minimal caller predates this input. Keep the reusable
  // contract callable without it: the job derives `<run_id>-<run_attempt>`
  // and the preflight rejects only a malformed explicit value.
  logicInputs.generation_token = {
    ...logicInputs.generation_token,
    required: false,
    default: '',
  };
  workflow.on = {
    workflow_call: {
      inputs: logicInputs,
      secrets: {
        FIREBASE_SERVICE_ACCOUNT_JSON: { required: false },
        CODEX_AUTH_JSON: { required: false },
      },
    },
  };
  delete workflow.concurrency;
  workflow.permissions = { ...LOGIC_GROUP_PERMISSIONS };
  if (job.permissions !== undefined) {
    if (canonicalJson(job.permissions) !== canonicalJson(withSourceRelayJobPermissions(GENERATED_GROUP_PERMISSIONS))) {
      throw new Error(`crawler-group-${nn}: undeclared job-level permissions`);
    }
    job.permissions = withSourceRelayJobPermissions(workflow.permissions);
  }

  // Workday crawlers run concurrently in this job. Give their shared client a
  // runner-local coordination directory so separate processes observe the
  // same egress cooldown state. Other crawlers simply ignore this setting.
  job.steps.unshift(logicWorkdayEgressStateStep());

  const checkoutAt = job.steps.findIndex((step) => step?.uses?.startsWith('actions/checkout@'));
  const rcAt = job.steps.findIndex((step) => step?.name === 'Load secrets from Remote Config');
  if (checkoutAt < 0 || rcAt < 0) throw new Error(`crawler-group-${nn}: generated bootstrap steps missing`);
  const checkout = job.steps[checkoutAt];
  checkout.name = 'Checkout frontaliere-si-o-no (public, read-only)';
  checkout.with = {
    repository: SITE_REPOSITORY,
    'fetch-depth': checkout.with?.['fetch-depth'],
    'persist-credentials': false,
  };

  job.steps[rcAt] = logicRemoteConfigStep();
  job.steps.splice(rcAt + 1, 0, logicWriteAuthStep(members));

  const guardAt = job.steps.findIndex(
    (step) => step?.name === 'Guard: refuse a concurrent run of the other entry point',
  );
  if (guardAt < 0) throw new Error(`crawler-group-${nn}: live-run guard step missing`);
  job.steps[guardAt] = logicLiveRunGuardStep(`crawler-group-${nn}`);

  for (const step of job.steps) {
    if (step?.uses?.startsWith('./.github/actions/')) {
      step.uses = `${SITE_REPOSITORY}/${step.uses.slice(2)}@main`;
    }
    if (!isCrawlerLaunchStep(step)) continue;
    delete step.env?.GH_TOKEN;
    for (const [key, value] of Object.entries(step.env ?? {})) {
      step.env[key] = normalizeCrawlerInputReferences(value);
    }
  }

  const body = YAML.stringify({
    name: crawlerLogicWorkflowName(nn),
    on: workflow.on,
    permissions: workflow.permissions,
    env: workflow.env,
    jobs: workflow.jobs,
  }, { lineWidth: 0 });
  return `${logicPreamble(existingText, nn)}${body}`;
}

/**
 * @param {{
 *   groupResults?: Array<{groupIndex: number, content: string}>,
 *   workflowsDir?: string,
 *   write?: boolean,
 * }} [options]
 */
export function generateCrawlerLogicArtifacts({
  groupResults,
  workflowsDir = WORKFLOWS_DIR,
  write = true,
} = {}) {
  if (!Array.isArray(groupResults) || groupResults.length !== GROUP_COUNT) {
    throw new Error(`logic generation requires exactly ${GROUP_COUNT} generated groups`);
  }
  if (write) fs.mkdirSync(workflowsDir, { recursive: true });
  const rendered = groupResults.map((result) => {
    const nn = String(result.groupIndex).padStart(2, '0');
    const fileName = `crawler-group-${nn}-logic.yml`;
    const outputPath = path.join(workflowsDir, fileName);
    const existingText = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : '';
    const content = buildCrawlerLogicWorkflow(result.content, {
      groupIndex: result.groupIndex,
      existingText,
    });
    YAML.parse(content);
    return { fileName, content };
  });
  assertWorkflowSizeBudget(rendered.map(({ fileName, content }) => ({ file: path.join(path.relative(REPO_ROOT, workflowsDir), fileName), content })));
  if (write) {
    for (const artifact of rendered) {
      writeFileAtomic(path.join(workflowsDir, artifact.fileName), artifact.content);
    }
  }
  return rendered;
}

function normalizedContractStep(step, side, fileName, members) {
  const copy = structuredClone(step);

  if (typeof copy?.uses === 'string' && copy.uses.startsWith('actions/checkout@')) {
    const allowedWith = side === 'generated'
      ? new Set(['repository', 'fetch-depth', 'ref', 'clean', 'persist-credentials', 'sparse-checkout', 'sparse-checkout-cone-mode'])
      : new Set(['repository', 'fetch-depth', 'persist-credentials']);
    const unexpected = Object.keys(copy.with ?? {}).filter((key) => !allowedWith.has(key));
    if (unexpected.length > 0) {
      throw new Error(`${fileName}: checkout ${side} has undeclared differences: ${unexpected.join(', ')}`);
    }
    if (side === 'logic' && copy.with?.repository !== SITE_REPOSITORY) {
      throw new Error(`${fileName}: logic checkout does not target ${SITE_REPOSITORY}`);
    }
    if (side === 'logic' && copy.with?.['persist-credentials'] !== false) {
      throw new Error(`${fileName}: logic site checkout must disable persisted credentials`);
    }
    // Conserva ogni campo step-level presente o futuro (`if`, `timeout-*`,
    // shell, continue-on-error...). Le sole differenze dichiarate sono il nome,
    // il repository/ref del checkout cross-repo e il suo profilo sparse.
    copy.name = 'Checkout';
    delete copy.with.repository;
    delete copy.with['persist-credentials'];
    if (side === 'generated') {
      delete copy.with.ref;
      delete copy.with.clean;
      delete copy.with['sparse-checkout'];
      delete copy.with['sparse-checkout-cone-mode'];
    }
    return copy;
  }

  if (copy?.name === 'Load secrets from Remote Config') {
    const expected = side === 'generated' ? localRemoteConfigStep() : logicRemoteConfigStep();
    if (canonicalJson(copy) !== canonicalJson(expected)) {
      throw new Error(`${fileName}: ${side} RC bootstrap drifted from its complete allowed form`);
    }
    return { name: copy.name, run: 'node scripts/load-rc-env.mjs' };
  }

  if (copy?.name === 'Configure shared Workday egress state') {
    if (canonicalJson(copy) !== canonicalJson(logicWorkdayEgressStateStep())) {
      throw new Error(`${fileName}: undeclared Workday egress state bootstrap difference`);
    }
    return null;
  }

  if (copy?.name === 'Bootstrap write auth for frontaliere-si-o-no (GITHUB_PAT from Remote Config)') {
    if (side !== 'logic' || canonicalJson(copy) !== canonicalJson(logicWriteAuthStep(members))) {
      throw new Error(`${fileName}: undeclared write-auth bootstrap difference`);
    }
    return null;
  }

  if (copy?.name === 'Guard: refuse a concurrent run of the other entry point') {
    const nn = /crawler-group-(\d{2})/.exec(fileName)?.[1];
    const groupName = `crawler-group-${nn}`;
    const expected = side === 'generated' ? liveRunGuardStep(groupName) : logicLiveRunGuardStep(groupName);
    if (!nn || canonicalJson(copy) !== canonicalJson(expected)) {
      throw new Error(`${fileName}: ${side} live-run guard drifted from its complete allowed form`);
    }
    return { name: copy.name };
  }

  if (copy?.name === 'Release cross-entry crawler live-run lease') {
    const nn = /crawler-group-(\d{2})/.exec(fileName)?.[1];
    const groupName = `crawler-group-${nn}`;
    const expected = liveRunLeaseReleaseStep(groupName);
    if (!nn || canonicalJson(copy) !== canonicalJson(expected)) {
      throw new Error(`${fileName}: ${side} live-run lease release drifted from its complete allowed form`);
    }
    return copy;
  }

  // Accept both the historical `@main` references and immutable pins. The
  // generated corpus workflow must execute the local copy regardless of how
  // the site references its own composite action.
  const composite = /^valerielinc-ops\/frontaliere-si-o-no\/(\.github\/actions\/[^@]+)@[^\s]+$/.exec(copy?.uses ?? '');
  if (composite) copy.uses = `./${composite[1]}`;
  return isCrawlerLaunchStep(copy) ? normalizedCrawlerStep(copy) : copy;
}

function normalizedJobContract(workflow, side, fileName) {
  const jobEntries = Object.entries(workflow.jobs ?? {});
  if (jobEntries.length !== 1) throw new Error(`${fileName}: expected exactly one job`);
  const [jobName, job] = jobEntries[0];
  const normalizedJob = structuredClone(job);
  // The only allowed job-level block is the relay's: the side's own workflow
  // permissions plus `id-token: write`. Compare it as that single scope.
  if (normalizedJob.permissions !== undefined) {
    if (canonicalJson(normalizedJob.permissions) !== canonicalJson(withSourceRelayJobPermissions(workflow.permissions))) {
      throw new Error(`${fileName}: ${side} job permissions are not the relay form`);
    }
    normalizedJob.permissions = { 'id-token': 'write' };
  }
  const members = (job.steps ?? []).filter(isCrawlerLaunchStep).length;
  const workdayStepIndexes = (job.steps ?? [])
    .map((step, index) => step?.name === 'Configure shared Workday egress state' ? index : -1)
    .filter((index) => index >= 0);
  const hasOptionalGeneratedWorkdayBootstrap = side === 'generated'
    && workdayStepIndexes.length === 0;
  if (!hasOptionalGeneratedWorkdayBootstrap
      && (workdayStepIndexes.length !== 1 || workdayStepIndexes[0] !== 0)) {
    throw new Error(`${fileName}: Workday egress state bootstrap must be first and unique when present in ${side} workflows`);
  }
  const steps = (job.steps ?? [])
    .map((step) => normalizedContractStep(step, side, fileName, members))
    .filter(Boolean);
  normalizedJob.steps = steps;
  return { jobName, env: workflow.env, job: normalizedJob };
}

/**
 * I `*-logic.yml` erano copie manuali: la loro parita' col generatore era
 * solo accidentale. Questo confronto fail-closed copre l'intero job (setup,
 * roster, env e shell body) e normalizza esclusivamente le differenze
 * dichiarate del workflow_call cross-repo: checkout esplicito, bootstrap dello
 * stato egress Workday, bootstrap PAT, composite action assolute e token
 * ambient rimosso dai crawler.
 */
export function assertCrawlerLogicParity(generatedWorkflowText, logicWorkflowText, fileName = 'crawler logic') {
  const generatedWorkflow = YAML.parse(generatedWorkflowText);
  const logicWorkflow = YAML.parse(logicWorkflowText);
  const generatedKeys = Object.keys(generatedWorkflow).sort();
  const logicKeys = Object.keys(logicWorkflow).sort();
  if (JSON.stringify(generatedKeys) !== JSON.stringify(['concurrency', 'env', 'jobs', 'name', 'on', 'permissions']) ||
      JSON.stringify(logicKeys) !== JSON.stringify(['env', 'jobs', 'name', 'on', 'permissions'])) {
    throw new Error(`${fileName}: undeclared top-level workflow metadata`);
  }
  const generatedJobName = Object.keys(generatedWorkflow.jobs ?? {})[0] ?? '';
  const nn = /_(\d{2})$/.exec(generatedJobName)?.[1];
  const generatedMembers = Object.values(generatedWorkflow.jobs ?? {})[0]?.steps
    ?.filter(isCrawlerLaunchStep).length;
  if (!nn || generatedWorkflow.name !== `Crawler Group ${nn} (${generatedMembers} crawlers)` ||
      logicWorkflow.name !== crawlerLogicWorkflowName(nn) ||
      canonicalJson(generatedWorkflow.concurrency) !== canonicalJson({
    group: `jobs-crawler-group-${nn}`,
    'cancel-in-progress': false,
  }) || canonicalJson(generatedWorkflow.permissions) !== canonicalJson({ contents: 'write', issues: 'write' }) ||
      logicWorkflow.concurrency !== undefined ||
      canonicalJson(logicWorkflow.permissions) !== canonicalJson({ contents: 'read' })) {
    throw new Error(`${fileName}: reusable metadata drifted from the allowed cross-repo form`);
  }
  const generatedTrigger = generatedWorkflow.on;
  const logicTrigger = logicWorkflow.on;
  const expectedSecrets = {
        FIREBASE_SERVICE_ACCOUNT_JSON: { required: false },
        CODEX_AUTH_JSON: { required: false },
  };
  const expectedLogicInputs = structuredClone(generatedTrigger.workflow_dispatch.inputs);
  expectedLogicInputs.generation_token = {
    ...expectedLogicInputs.generation_token,
    required: false,
    default: '',
  };
  if (JSON.stringify(Object.keys(generatedTrigger ?? {})) !== JSON.stringify(['workflow_dispatch']) ||
      JSON.stringify(Object.keys(generatedTrigger?.workflow_dispatch ?? {})) !== JSON.stringify(['inputs']) ||
      JSON.stringify(Object.keys(logicTrigger ?? {})) !== JSON.stringify(['workflow_call']) ||
      JSON.stringify(Object.keys(logicTrigger?.workflow_call ?? {}).sort()) !== JSON.stringify(['inputs', 'secrets']) ||
      canonicalJson(expectedLogicInputs) !== canonicalJson(logicTrigger.workflow_call.inputs) ||
      canonicalJson(logicTrigger.workflow_call.secrets) !== canonicalJson(expectedSecrets)) {
    throw new Error(`${fileName}: workflow_call inputs/secrets drifted from the generated contract`);
  }
  const generated = normalizedJobContract(generatedWorkflow, 'generated', fileName);
  const logic = normalizedJobContract(logicWorkflow, 'logic', fileName);
  if (canonicalJson(generated) !== canonicalJson(logic)) {
    throw new Error(`${fileName} drifted from generate-crawler-group-workflows.mjs (full job mismatch)`);
  }
  return logic.job.steps
    .filter(isCrawlerLaunchStep)
    .map((step) => step.id.replace(/^crawler-launch-/, ''));
}

function checkoutWithSparse(sourceWith, sparsePatterns, ref = 'main') {
  return {
    ...(sourceWith ?? {}),
    repository: SITE_REPOSITORY,
    ref,
    clean: true,
    'persist-credentials': false,
    'sparse-checkout': sparsePatterns.join('\n'),
    'sparse-checkout-cone-mode': false,
  };
}

/**
 * Build the bounded recovery branch for a failed sparse site checkout.
 *
 * `actions/checkout` can leave a valid but dirty sparse repository behind when
 * a fetch or sparse materialization fails.  The retry must restore that
 * temporary state before the action gets a second chance; otherwise the
 * action's own `clean` only observes the half-written checkout.  If the
 * partial repository has no HEAD, discard it only when its metadata is a
 * canonical workspace repository or a linked Git worktree whose metadata root
 * is under the repository's common `worktrees` directory; arbitrary or
 * symlinked metadata remains fail-closed.
 */
export function retrySparseCheckout({
  primaryId = 'site_checkout_primary',
  sourceCheckout,
  checkout,
  backoffSeconds = CROSS_REPO_BACKOFF_SECONDS,
} = {}) {
  if (!sourceCheckout?.uses || !checkout || !primaryId) {
    throw new Error('retrySparseCheckout requires checkout inputs');
  }

  const prepareId = 'site_checkout_retry_prepare';
  const backoff = {
    name: `Backoff ${backoffSeconds}s before checkout retry`,
    if: `steps.${primaryId}.outcome == 'failure'`,
    run: [
      `echo "First sparse checkout failed; retrying in ${backoffSeconds}s"`,
      `sleep ${backoffSeconds}`,
    ].join('\n'),
  };
  const prepare = {
    name: 'Reset sparse checkout state before retry',
    id: prepareId,
    if: `steps.${primaryId}.outcome == 'failure'`,
    run: [
      'set -euo pipefail',
      'cleanWorkspaceBeforeRetry() {',
      '  local workspace="${GITHUB_WORKSPACE:-}"',
      '  if [ -z "$workspace" ] || [ "$workspace" = "/" ] || [ ! -d "$workspace" ]; then',
      '    echo "::error::GITHUB_WORKSPACE is empty, unsafe, or not a directory; refusing workspace cleanup" >&2',
      '    return 1',
      '  fi',
      '  find "$workspace" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +',
      '}',
      'retrySparseCheckout() {',
      '  local workspace="${GITHUB_WORKSPACE:-}"',
      '  if [ -z "$workspace" ] || [ "$workspace" = "/" ]; then',
      '    echo "::error::GITHUB_WORKSPACE is empty or unsafe; refusing sparse checkout retry" >&2',
      '    return 1',
      '  fi',
      '  if [ ! -e "$workspace/.git" ]; then',
      '    cleanWorkspaceBeforeRetry',
      '    echo "No partial Git metadata found; starting the retry from an empty workspace"',
      '    return 0',
      '  fi',
      '  local git_dir common_git_dir',
      '  if ! git_dir="$(git -C "$workspace" rev-parse --absolute-git-dir 2>/dev/null)" || ! common_git_dir="$(git -C "$workspace" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then',
      '    echo "::error::Sparse checkout retry found unreadable Git metadata; refusing to reuse the workspace" >&2',
      '    return 1',
      '  fi',
      '  isSafeGitDir() {',
      '    local workspace="$1" git_dir="$2" common_git_dir="$3"',
      '    [ -n "$git_dir" ] && [ -n "$common_git_dir" ] && [ "$workspace" != "/" ] && [ -d "$workspace" ] && [ -d "$git_dir" ] && [ -d "$common_git_dir" ] && [ ! -L "$workspace/.git" ] && [ ! -L "$git_dir" ] && [ ! -L "$common_git_dir" ] || return 1',
      '    git_dir="$(realpath "$git_dir" 2>/dev/null)" || return 1',
      '    common_git_dir="$(realpath "$common_git_dir" 2>/dev/null)" || return 1',
      '    if [ -d "$workspace/.git" ]; then [ "$git_dir" = "$(realpath "$workspace/.git" 2>/dev/null)" ] && [ "$common_git_dir" = "$git_dir" ]; return; fi',
      '    [ -f "$workspace/.git" ] && [ "$git_dir" != "$common_git_dir" ] && [ "$(dirname "$git_dir")" = "$common_git_dir/worktrees" ] || return 1',
      '    [ -d "$common_git_dir/worktrees" ] && [ ! -L "$common_git_dir/worktrees" ] && [ -f "$git_dir/gitdir" ] && [ ! -L "$git_dir/gitdir" ] || return 1',
      '    [ "$(realpath "$(cat "$git_dir/gitdir" 2>/dev/null)" 2>/dev/null)" = "$(realpath "$workspace/.git" 2>/dev/null)" ]',
      '  }',
      '  if ! isSafeGitDir "$workspace" "$git_dir" "$common_git_dir"; then',
      '    echo "::error::Sparse checkout retry found unsafe Git metadata; refusing to reuse the workspace" >&2',
      '    return 1',
      '  fi',
      '  git_dir="$(realpath "$git_dir")"',
      '  common_git_dir="$(realpath "$common_git_dir")"',
      '  [ "$common_git_dir" = "$git_dir" ] && common_git_dir=""',
      '  while IFS= read -r -d "" lock_file; do',
      '    rm -f -- "$lock_file"',
      '  done < <(find "$git_dir" -path "$git_dir/worktrees" -prune -o -type f -name "*.lock" -print0; [ -z "$common_git_dir" ] || find "$common_git_dir" -path "$common_git_dir/worktrees" -prune -o -type f -name "*.lock" -print0)',
      '  if ! git -C "$workspace" rev-parse --verify HEAD >/dev/null 2>&1; then',
      '    rm -rf -- "$workspace/.git"',
      '    echo "Discarded incomplete Git metadata; the retry will initialize a clean sparse checkout"',
      '    return 0',
      '  fi',
      '  git -C "$workspace" reset --hard HEAD',
      '  git -C "$workspace" clean -ffdx',
      '  # Keep sparse mode enabled: disabling it would materialize the full repository.',
      '  # The second actions/checkout invocation replaces the sparse patterns atomically.',
      '}',
      'retrySparseCheckout',
    ].join('\n'),
  };
  const retry = {
    name: 'Checkout frontaliere-si-o-no (attempt 2/2, sparse)',
    id: 'site_checkout_retry',
    if: `steps.${primaryId}.outcome == 'failure' && steps.${prepareId}.outcome == 'success'`,
    uses: sourceCheckout.uses,
    with: { ...checkout },
  };
  return { backoff, prepare, retry };
}

/**
 * Converte una logica workflow_call del sito in un workflow standalone del
 * corpus. Checkout e installazione possono essere ritentati prima di RC/crawl:
 * nessun retry puo' ripetere scritture parziali del crawler.
 */
export /**
 * Replace the "Prepare Firebase credentials ..." step of a translate-pending job with the
 * workload-identity login and hand the federated token to the Remote Config loader that
 * follows it. Fails closed when the logic no longer has the expected pair of steps.
 */
function federateRemoteConfigSteps(name, steps, label) {
  const prepareIndex = steps.findIndex((step) => typeof step?.name === 'string'
    && step.name.startsWith('Prepare Firebase credentials'));
  const loader = steps[prepareIndex + 1];
  if (prepareIndex < 0 || loader?.run !== 'node scripts/load-rc-env.mjs') {
    throw new Error(`${name}: ${label} has no Firebase credentials step followed by the Remote Config loader`);
  }
  steps.splice(prepareIndex, 1, {
    name: 'Authenticate to Firebase Remote Config',
    id: 'corpus_remote_config_auth',
    uses: SOURCE_RELAY_AUTH_ACTION,
    with: {
      workload_identity_provider: CORPUS_SOURCE_RELAY_WORKLOAD_IDENTITY_PROVIDER,
      service_account: 'corpus-actions-ci@frontaliere-ticino.iam.gserviceaccount.com',
      token_format: 'access_token',
      access_token_scopes: 'https://www.googleapis.com/auth/firebase.remoteconfig',
      create_credentials_file: false,
      export_environment_variables: false,
    },
  });
  loader.env = {
    ...loader.env,
    REMOTE_CONFIG_ACCESS_TOKEN: '${{ steps.corpus_remote_config_auth.outputs.access_token }}',
    REMOTE_CONFIG_PROJECT_ID: 'frontaliere-ticino',
  };
}

function buildStandaloneCrossRepoWorkflow({
  logicText,
  name,
  runName,
  workflowFile,
  trigger,
  concurrency,
  sparsePatterns = crossRepoCrawlerSparsePatterns(),
  runtimePaths = [],
  checkoutRef = 'main',
}) {
  if (!workflowFile) {
    throw new Error(`${name}: workflow file is required`);
  }
  const workflow = YAML.parse(logicText);
  const job = Object.values(workflow.jobs ?? {})[0];
  if (!job?.steps) throw new Error(`${name}: reusable logic has no runnable job steps`);
  const isTranslatePendingArtifact = workflowFile === 'translate-pending.yml';
  const timeoutRecoveryJob = isTranslatePendingArtifact
    ? workflow.jobs?.translate_timeout_recovery
    : null;
  if (timeoutRecoveryJob && !timeoutRecoveryJob.steps) {
    throw new Error(`${name}: timeout recovery job has no runnable steps`);
  }

  // Keep the portable workflow's run-name/job/step env aligned with the
  // canonical helper. `required: true` documents the supported caller, but an
  // empty dispatch value must still resolve identically in the observer name
  // and in every runtime consumer.
  if (/^crawler-group-\d{2}\.yml$/u.test(workflowFile)) {
    job.env = {
      ...(job.env ?? {}),
      CRAWLER_GENERATION_TOKEN: CRAWLER_GENERATION_TOKEN_EXPR,
    };
    job.permissions = withSourceRelayJobPermissions(STANDALONE_PERMISSIONS);
    const leaseIndex = job.steps.findIndex((step) => step?.name === 'Prepare Firebase credentials and global data lease');
    const rcStep = job.steps.find((step) => step?.name === 'Load secrets from Remote Config');
    if (leaseIndex < 0 || !rcStep) throw new Error(`${name}: portable crawler has no lease or Remote Config bootstrap`);
    job.steps.splice(leaseIndex, 1, {
      name: 'Prepare federated global data lease',
      run: [
        'if [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ]; then',
        '  echo "::error::GitHub OIDC is required for the global data pipeline lease."',
        '  exit 1',
        'fi',
        'echo "DATA_PIPELINE_LEASE=1" >> "$GITHUB_ENV"',
        'echo "DATA_PIPELINE_LEASE_AUTH=github-oidc" >> "$GITHUB_ENV"',
      ].join('\n'),
    }, {
      name: 'Authenticate to Firebase Remote Config',
      id: 'corpus_remote_config_auth',
      uses: SOURCE_RELAY_AUTH_ACTION,
      with: {
        workload_identity_provider: CORPUS_SOURCE_RELAY_WORKLOAD_IDENTITY_PROVIDER,
        service_account: 'corpus-actions-ci@frontaliere-ticino.iam.gserviceaccount.com',
        token_format: 'access_token',
        access_token_scopes: 'https://www.googleapis.com/auth/firebase.remoteconfig',
        create_credentials_file: false,
        export_environment_variables: false,
      },
    });
    rcStep.env = {
      ...rcStep.env,
      REMOTE_CONFIG_ACCESS_TOKEN: '${{ steps.corpus_remote_config_auth.outputs.access_token }}',
      REMOTE_CONFIG_PROJECT_ID: 'frontaliere-ticino',
    };

    for (const step of job.steps) {
      if (step?.id === SOURCE_RELAY_AUTH_STEP_ID) {
        step.with.workload_identity_provider = CORPUS_SOURCE_RELAY_WORKLOAD_IDENTITY_PROVIDER;
      }
      if (step?.env?.CRAWLER_GENERATION_TOKEN === CRAWLER_GENERATION_TOKEN_EXPR) {
        step.env.CRAWLER_GENERATION_TOKEN = CRAWLER_GENERATION_TOKEN_EXPR;
      }
    }
  }

  if (isTranslatePendingArtifact) {
    // The corpus account has no FIREBASE_SERVICE_ACCOUNT_JSON secret: its jobs read Remote
    // Config with a federated token (same pool, service account and loader contract as the
    // crawler-group artifacts above). The reusable logic keeps the secret path for a caller
    // that has the secret; only this standalone artifact swaps it.
    federateRemoteConfigSteps(name, job.steps, 'translate job');
    if (timeoutRecoveryJob) federateRemoteConfigSteps(name, timeoutRecoveryJob.steps, 'timeout recovery job');
  }

  const checkoutIndex = job.steps.findIndex((step) =>
    typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'));
  if (checkoutIndex < 0) throw new Error(`${name}: reusable logic has no actions/checkout step`);

  const sourceCheckout = job.steps[checkoutIndex];
  const checkout = checkoutWithSparse(sourceCheckout.with, sparsePatterns, checkoutRef);
  const primaryId = 'site_checkout_primary';
  const primary = {
    name: 'Checkout frontaliere-si-o-no (attempt 1/2, sparse)',
    id: primaryId,
    uses: sourceCheckout.uses,
    'continue-on-error': true,
    with: { ...checkout },
  };
  const { backoff, prepare, retry } = retrySparseCheckout({
    primaryId,
    sourceCheckout,
    checkout,
  });
  const reportCheckoutFailure = {
    name: 'Report exhausted site checkout',
    if: `always() && steps.${primaryId}.outcome == 'failure' && (steps.site_checkout_retry.outcome == 'failure' || steps.site_checkout_retry_prepare.outcome == 'failure')`,
    env: {
      GH_TOKEN: '${{ github.token }}',
      // scan-failed-runs e close-recovered-failure-issues riconoscono questo
      // titolo canonico: il checkout esaurito commenta la stessa issue invece
      // di creare un secondo segnale non richiudibile.
      ISSUE_TITLE: `Workflow Failure: ${name}`,
      RUN_URL: '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}',
    },
    run: [
      'message="Both sparse checkout attempts failed before crawler/translation logic started. Run: ${RUN_URL}"',
      'existing="$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --limit 100 --json number,title --jq \'.[] | select(.title == env.ISSUE_TITLE) | .number\' | head -n 1)"',
      'if [ -n "$existing" ]; then',
      '  gh issue comment "$existing" --repo "$GITHUB_REPOSITORY" --body "$message"',
      'else',
      '  gh issue create --repo "$GITHUB_REPOSITORY" --title "$ISSUE_TITLE" --body "$message"',
      'fi',
    ].join('\n'),
  };
  const checkoutReady = {
    name: 'Confirm site checkout succeeded',
    id: 'checkout',
    if: `always() && (steps.${primaryId}.outcome == 'success' || steps.site_checkout_retry.outcome == 'success')`,
    run: 'true',
  };
  const checkoutAbort = {
    name: 'Abort without a valid site checkout',
    id: 'checkout_abort',
    if: 'always() && steps.checkout.outcome != \'success\'',
    run: [
      'echo "::error::Neither sparse checkout attempt produced a valid site workspace; refusing to start crawler logic"',
      'exit 1',
    ].join('\n'),
  };
  job.steps.splice(checkoutIndex, 1, primary, backoff, prepare, retry, reportCheckoutFailure, checkoutReady, checkoutAbort);

  // A hard timeout cancels the long-running translate job before its trailing
  // `always()` step can publish the fallback marker. The source logic keeps a
  // small, separate compensation job for that outcome; carry its checkout
  // across the same sparse cross-repo boundary as the primary job.
  if (timeoutRecoveryJob) {
    const recoveryCheckoutIndex = timeoutRecoveryJob.steps.findIndex((step) =>
      typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'));
    if (recoveryCheckoutIndex < 0) {
      throw new Error(`${name}: timeout recovery job has no actions/checkout step`);
    }
    const recoveryCheckout = timeoutRecoveryJob.steps[recoveryCheckoutIndex];
    timeoutRecoveryJob.steps[recoveryCheckoutIndex] = {
      ...recoveryCheckout,
      name: 'Checkout frontaliere-si-o-no (sparse timeout recovery)',
      with: checkoutWithSparse(recoveryCheckout.with, sparsePatterns, checkoutRef),
    };
  }

  // A workflow rerun keeps the original run id and advances run_attempt. The
  // recovery planner can authorize exactly one such successor, but only after
  // the target has verified the immutable claim bound to its own head commit
  // and workflow blob. Keep this guard in the standalone corpus artifact only:
  // the reusable site logic is never itself the recovery target.
  if (workflowFile === 'translate-pending.yml') {
    const readyIndex = job.steps.findIndex((step) => step?.id === 'checkout');
    const abortIndex = job.steps.findIndex((step) => step?.id === 'checkout_abort');
    if (readyIndex < 0 || abortIndex < 0 || abortIndex <= readyIndex) {
      throw new Error(`${name}: checkout abort must follow the checkout readiness gate`);
    }
    job.steps.splice(abortIndex + 1, 0, {
      name: 'Validate recovery successor claim',
      id: 'recovery_guard',
      if: "steps.checkout.outcome == 'success' && github.run_attempt > 1",
      env: {
        GITHUB_API_URL: '${{ github.api_url }}',
        GITHUB_EVENT_NAME: '${{ github.event_name }}',
        GITHUB_RUN_ATTEMPT: '${{ github.run_attempt }}',
        GITHUB_RUN_ID: '${{ github.run_id }}',
        GITHUB_SHA: '${{ github.sha }}',
        GITHUB_TOKEN: '${{ github.token }}',
      },
      run: 'node scripts/ci/translate-recovery-successor-guard.mjs',
    });
  }

  const diagnosticFailureCondition =
    `failure() && (steps.${primaryId}.outcome == 'success' || steps.site_checkout_retry.outcome == 'success')`;
  let diagnosticReporter = null;

  // Il repository del sito e' ora il working tree locale del job: le due
  // composite action non devono piu' provocare un secondo codeload cross-repo.
  for (const step of job.steps) {
    if (typeof step?.run === 'string') {
      if (/^npm ci(?:\s|$)/.test(step.run)) {
        step.run = `bash scripts/ci/crawler-retry-cmd.sh ${step.run}`;
      } else if (step.run === 'npx playwright install --with-deps chromium') {
        step.run = `bash scripts/ci/crawler-retry-cmd.sh ${step.run}`;
      }
    }
    if (typeof step?.uses !== 'string') continue;
    const match = /^valerielinc-ops\/frontaliere-si-o-no\/(\.github\/actions\/[^@]+)@[^\s]+$/.exec(step.uses);
    if (match) step.uses = `./${match[1]}`;
    if (step.uses === './.github/actions/report-failure') {
      if (diagnosticReporter) {
        throw new Error(`${name}: standalone workflow has multiple diagnostic failure reporters`);
      }
      diagnosticReporter = step;
      if (isTranslatePendingArtifact && step.name === 'Report failure to GitHub Issues') {
        if (typeof step.if !== 'string'
          || !step.if.includes("steps.repair_stale_descriptions.outcome == 'failure'")) {
          throw new Error(`${name}: failure reporter must preserve the tolerated stale-description prepass failure`);
        }
        step.if = `${step.if} && (steps.${primaryId}.outcome == 'success' || steps.site_checkout_retry.outcome == 'success')`;
      } else {
        step.if = diagnosticFailureCondition;
      }
      step.with = {
        ...step.with,
        title: `Workflow Failure: ${name}`,
        'github-token': '${{ github.token }}',
        repo: '${{ github.repository }}',
        'workflow-name': name,
        // Il working tree del job e' il checkout SITO. La copia byte-identica
        // dell'artifact corpus vive nel bundle portabile, non sotto workflows/
        // dove esiste ancora il chiamante locale disabilitato.
        'workflow-file': `.github/corpus-workflows/${workflowFile}`,
      };
    }
  }

  // I gruppi crawler riportavano i guasti interni dei singoli crawler, ma non
  // quelli degli step condivisi fra checkout e avvio della logica (setup-node,
  // npm ci, Remote Config e composite action). Il reporter checkout resta uno
  // shell step separato perché, se entrambi i checkout falliscono, l'action
  // locale non esiste nel working tree. Dopo almeno un checkout riuscito,
  // invece, questo catch-all viene inserito PRIMA del primo crawler launcher:
  // vede i guasti del setup condiviso ma non duplica le issue per-crawler che
  // ogni crawler processa gia' da solo.
  if (!diagnosticReporter) {
    const firstCrawlerAt = job.steps.findIndex(isCrawlerLaunchStep);
    if (firstCrawlerAt < 0) {
      throw new Error(`${name}: no diagnostic reporter and no crawler boundary`);
    }
    job.steps.splice(firstCrawlerAt, 0, {
      name: 'Report shared setup failure to GitHub Issues',
      if: diagnosticFailureCondition,
      uses: './.github/actions/report-failure',
      with: {
        title: `Workflow Failure: ${name}`,
        'closed-by': 'close-recovered-failure-issues',
        'github-token': '${{ github.token }}',
        repo: '${{ github.repository }}',
        'workflow-name': name,
        'workflow-file': `.github/corpus-workflows/${workflowFile}`,
        priority: '2',
      },
    });
  }

  // A rejected successor guard makes the default-success steps skip, but an
  // `always()` condition would otherwise keep running translation, assembly,
  // observability and publication steps without their setup. That produces
  // misleading cascade failures (for example missing `undici` or Firebase
  // credentials) and can reach side effects on an unauthorized rerun. Keep
  // cleanup and the failure reporter alive; every other post-guard
  // `always()` step must prove either a normal first attempt or a verified
  // successor before it runs.
  if (workflowFile === 'translate-pending.yml') {
    const guardIndex = job.steps.findIndex((step) => step?.id === 'recovery_guard');
    if (guardIndex < 0) throw new Error(`${name}: recovery guard was not generated`);
    const recoveryReady = "(github.run_attempt == 1 || steps.recovery_guard.outcome == 'success')";
    for (let index = guardIndex + 1; index < job.steps.length; index += 1) {
      const step = job.steps[index];
      if (step?.name === 'Cleanup Codex auth broker') continue;
      if (typeof step?.if === 'string' && step.if.includes('always()')) {
        step.if = `${step.if} && ${recoveryReady}`;
      }
    }
  }

  if (isTranslatePendingArtifact) {
    // A first attempt has no successor guard to execute, so it is implicitly
    // authorized. Reruns must expose the real guard outcome to the separate
    // timeout-recovery job; otherwise a denied CAS claim could still publish
    // the fallback marker through a downstream `always()` job.
    job.outputs = {
      ...(job.outputs ?? {}),
      recovery_guard: "${{ github.run_attempt == 1 && 'success' || steps.recovery_guard.outcome }}",
    };
    job.needs = 'translate_queue_guard';
    job.if = "needs.translate_queue_guard.outputs.run == 'true'";
    job.concurrency = concurrency;
    if (timeoutRecoveryJob) {
      timeoutRecoveryJob.needs = ['translate_queue_guard', 'translate'];
      timeoutRecoveryJob.if = "always() && needs.translate_queue_guard.outputs.run == 'true' && needs.translate.result != 'success' && needs.translate.result != 'skipped' && needs.translate.outputs.recovery_guard == 'success' && inputs.dry_run != true";
    }
  }

  if (job.permissions !== undefined) {
    if (job.permissions?.['id-token'] !== 'write') {
      throw new Error(`${name}: undeclared job-level permissions`);
    }
    job.permissions = withSourceRelayJobPermissions(STANDALONE_PERMISSIONS);
  }

  if (workflowFile === 'crawler-group-23.yml') {
    job.steps.unshift(cleanupCrawlerGenerationState({ phase: 'startup' }));
    job.steps.push(cleanupCrawlerGenerationState());
  }

  const standalone = {
    name,
    ...(runName ? { 'run-name': runName } : {}),
    on: trigger,
    ...(isTranslatePendingArtifact ? {} : { concurrency }),
    permissions: { ...STANDALONE_PERMISSIONS, ...(isTranslatePendingArtifact ? { 'id-token': 'write' } : {}) },
    env: workflow.env,
    jobs: isTranslatePendingArtifact
      ? {
          translate_queue_guard: translatePendingQueueGuardJob(),
          translate: job,
          ...(timeoutRecoveryJob ? { translate_timeout_recovery: timeoutRecoveryJob } : {}),
        }
      : workflow.jobs,
  };

  const yaml = YAML.stringify(standalone, { lineWidth: 0 });
  const runtimeDependencyHeader = runtimePaths.length > 0
    ? [
        ...[...runtimePaths].sort().map((runtimePath) => `# - ${runtimePath}`),
      ]
    : [];
  const portableWorkflowHeader = workflowFile === 'translate-pending.yml'
    ? TRANSLATION_WRITE_BOUNDARY_HEADER
    : [];
  return [
    '# AUTO-GENERATED.',
    ...portableWorkflowHeader,
    ...runtimeDependencyHeader,
    yaml,
  ].join('\n');
}

function groupTrigger(logic) {
  const inputs = structuredClone(logic.on.workflow_call.inputs);
  const runtimeInputs = {};
  for (const input of Object.keys(CRAWLER_RUNTIME_INPUTS)) {
    if (!Object.hasOwn(inputs, input)) continue;
    runtimeInputs[input] = inputs[input];
    delete inputs[input];
  }
  // The site orchestrator always passes its correlation token. A manual
  // dispatch used to be forced to invent one because the input was required,
  // and free-form values (`backlog-100-…`) failed only at commit time. Leave
  // it empty and the job derives `<run_id>-<run_attempt>`, the same grammar
  // the orchestrator uses; an explicit malformed value still fails closed,
  // now in the preflight before any crawl.
  inputs.generation_token = { ...GENERATION_TOKEN_DISPATCH_INPUT };
  return {
    workflow_dispatch: {
      inputs: {
        ...inputs,
        site_code_commit: {
          description: 'Full immutable site commit used by this generation (empty keeps legacy main)',
          required: false,
          default: '',
          type: 'string',
        },
        ...runtimeInputs,
      },
    },
  };
}

function translateTrigger(logic) {
  // Valerie's translate-pending-site.yml owns the translation schedule.
  return { workflow_dispatch: { inputs: logic.on.workflow_call.inputs } };
}

function canonicalizePortableCrawlerIdentities(content, logic, sourceMembers) {
  const logicJob = Object.values(logic.jobs ?? {})[0];
  const logicSteps = logicJob?.steps ?? [];
  let canonicalContent = content;
  const canonicalMembers = sourceMembers.map((sourceSlug) => {
    const canonicalSlug = CRAWLER_STEP_ID_OVERRIDES[sourceSlug] ?? sourceSlug;
    const sourceStep = logicSteps.find((step) => step?.id === `crawler-launch-${sourceSlug}`);
    if (canonicalSlug !== sourceSlug && sourceStep?.env?.JOBS_HOUSEKEEPING_SCOPE !== canonicalSlug) {
      throw new Error(
        `portable crawler identity ${canonicalSlug} for ${sourceSlug} does not match JOBS_HOUSEKEEPING_SCOPE ${JSON.stringify(sourceStep?.env?.JOBS_HOUSEKEEPING_SCOPE)}`,
      );
    }
    if (canonicalSlug === sourceSlug) return sourceSlug;

    const launchIdPattern = new RegExp(`^(\\s*)id: crawler-launch-${sourceSlug}$`, 'gmu');
    const resultIdPattern = new RegExp(`^(\\s*)id: crawler-${sourceSlug}$`, 'gmu');
    const launchReferencePattern = new RegExp(`crawler-launch-${sourceSlug}(?![a-z0-9-])`, 'gu');
    const launchMatches = [...canonicalContent.matchAll(launchIdPattern)];
    const resultMatches = [...canonicalContent.matchAll(resultIdPattern)];
    if (launchMatches.length !== 1 || resultMatches.length !== 1) {
      throw new Error(
        `portable workflow must contain one launcher and one result identity for ${sourceSlug}; found ${launchMatches.length} launcher(s), ${resultMatches.length} result(s)`,
      );
    }
    canonicalContent = canonicalContent
      .replace(launchIdPattern, `$1id: crawler-launch-${canonicalSlug}`)
      .replace(resultIdPattern, `$1id: crawler-${canonicalSlug}`)
      .replace(launchReferencePattern, `crawler-launch-${canonicalSlug}`);
    return canonicalSlug;
  });
  return { content: canonicalContent, members: canonicalMembers };
}

function removePortableWorkdayEgressStateStep(content, workflowFile) {
  if (!workflowFile.startsWith('crawler-group-') || !workflowFile.endsWith('.yml')) return content;

  const expected = logicWorkdayEgressStateStep();
  const lines = content.split('\n');
  const stepIndex = lines.findIndex((line) => line.trim() === `- name: ${expected.name}`);
  if (stepIndex < 0) {
    throw new Error(`${workflowFile}: portable workflow is missing the Workday egress state bootstrap`);
  }
  const expectedLines = [
    `- name: ${expected.name}`,
    `shell: ${expected.shell}`,
    `run: ${expected.run}`,
  ];
  if (expectedLines.some((line, offset) => lines[stepIndex + offset]?.trim() !== line)) {
    throw new Error(`${workflowFile}: portable Workday egress state bootstrap drifted from its generated form`);
  }
  lines.splice(stepIndex, expectedLines.length);
  return lines.join('\n');
}

/** Genera i 24 workflow crawler + translate-pending e il loro contratto hash. */
/**
 * @param {{
 *   groupResults?: Array<{groupIndex: number, content: string}>,
 *   outDir?: string,
 *   contractPath?: string,
 *   workflowsDir?: string,
 *   translateLogicPath?: string,
 *   sourceCommit?: string,
 *   sourceRef?: string,
 *   write?: boolean,
 * }} [options]
 */
export function generateCrossRepoExecutionArtifacts({
  groupResults,
  outDir,
  contractPath,
  workflowsDir = WORKFLOWS_DIR,
  translateLogicPath = TRANSLATE_LOGIC_PATH,
  sourceCommit,
  sourceRef,
  write = true,
} = {}) {
  if (!outDir || !contractPath) throw new Error('cross-repo generation requires outDir and contractPath');
  if (!Array.isArray(groupResults) || groupResults.length !== GROUP_COUNT) {
    throw new Error(`cross-repo generation requires exactly ${GROUP_COUNT} generated groups`);
  }
  if (!validateCrawlerGenerationRoster(groupResults.generationRoster).valid) {
    throw new Error('cross-repo generation requires a valid crawler generation roster');
  }
  const source = resolveCrawlerContractSource({ sourceCommit, sourceRef });
  const generatorSha256 = sha256(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'));

  const artifacts = [];
  const artifactContents = [];
  const workflowPayloads = new Map();
  for (const result of groupResults) {
    const nn = String(result.groupIndex).padStart(2, '0');
    const fileName = `crawler-group-${nn}.yml`;
    const logicPath = path.join(workflowsDir, `crawler-group-${nn}-logic.yml`);
    const logicText = fs.readFileSync(logicPath, 'utf8');
    const members = assertCrawlerLogicParity(result.content, logicText, path.basename(logicPath));
    const logic = YAML.parse(logicText);
    const renderPortable = (sourceLogicText) => {
      const rawContent = buildStandaloneCrossRepoWorkflow({
        logicText: sourceLogicText,
        name: `Crawler Group ${nn} (sparse cross-repo execution)`,
        runName: `crawler-generation-${CRAWLER_GENERATION_TOKEN_EXPR}-group-${nn}`,
        workflowFile: fileName,
        trigger: groupTrigger(logic),
        concurrency: { group: `jobs-crawler-group-${nn}`, 'cancel-in-progress': false },
        runtimePaths: CRAWLER_GENERATION_RUNTIME_PATHS,
        checkoutRef: "${{ inputs.site_code_commit || 'main' }}",
      });
      return canonicalizePortableCrawlerIdentities(rawContent, logic, members);
    };
    let portable = renderPortable(logicText);
    if (Buffer.byteLength(portable.content, 'utf8') > GENERATED_WORKFLOW_SIZE_BUDGET_BYTES
        && Array.isArray(result.memberSpecs)) {
      // The portable checkout/retry wrapper is larger than the site workflow.
      // Compact only this group's generated crawler shell comments when that
      // extra wrapper would otherwise push it over the shared file budget.
      const compactLogicText = compactCrawlerLogicShells(
        logicText,
        result.groupIndex,
        result.memberSpecs,
      );
      const compactPortable = renderPortable(compactLogicText);
      if (Buffer.byteLength(compactPortable.content, 'utf8')
          < Buffer.byteLength(portable.content, 'utf8')) {
        portable = compactPortable;
      }
      if (Buffer.byteLength(portable.content, 'utf8') > GENERATED_WORKFLOW_SIZE_BUDGET_BYTES) {
        const tightLogicText = compactCrawlerLogicShells(
          logicText,
          result.groupIndex,
          result.memberSpecs,
          { tight: true },
        );
        const tightPortable = renderPortable(tightLogicText);
        if (Buffer.byteLength(tightPortable.content, 'utf8')
            < Buffer.byteLength(portable.content, 'utf8')) {
          portable = tightPortable;
        }
      }
    }
    // The Workday client derives this same runner-local path from
    // RUNNER_TEMP plus CRAWLER_GROUP_MAX_PARALLEL/JOBS_SLICE_FILE. Keep the
    // explicit bootstrap in reusable site logic, but omit its duplicate from
    // the portable artifact after size-profile selection. Selecting the
    // profile before removal keeps existing compact groups byte-stable apart
    // from the redundant step itself.
    const content = removePortableWorkdayEgressStateStep(portable.content, fileName);
    YAML.parse(content);
    workflowPayloads.set(fileName, content);
    artifactContents.push(content);
    artifacts.push({
      file: fileName,
      sourceLogic: path.basename(logicPath),
      sourceSha256: sha256(logicText),
      artifactSha256: sha256(content),
      generatorSha256,
      members: portable.members,
    });
  }

  const translateLogicText = fs.readFileSync(translateLogicPath, 'utf8');
  const translateLogic = YAML.parse(translateLogicText);
  const translateContent = buildStandaloneCrossRepoWorkflow({
    logicText: translateLogicText,
    name: 'Translate Pending Jobs (sparse cross-repo execution)',
    workflowFile: 'translate-pending.yml',
    trigger: translateTrigger(translateLogic),
    concurrency: { group: 'jobs-data-pipeline', 'cancel-in-progress': false, queue: 'max' },
  });
  YAML.parse(translateContent);
  workflowPayloads.set('translate-pending.yml', translateContent);
  artifactContents.push(translateContent);
  artifacts.push({
    file: 'translate-pending.yml',
    sourceLogic: path.basename(translateLogicPath),
    sourceSha256: sha256(translateLogicText),
    artifactSha256: sha256(translateContent),
    generatorSha256,
    members: [],
  });

  const bucketTable = loadJson(CHECKOUT_BUCKETS_PATH);
  const excluded = bucketTable.buckets.filter((bucket) => CROSS_REPO_SAFE_EXCLUDED_BUCKETS.has(bucket.id));
  const crawlerMembers = artifacts.flatMap((artifact) => artifact.members);
  const crawlerRosterCardinality = buildCrawlerRosterCardinality({
    sourceCommit: source.sourceCommit,
    roster: groupResults.generationRoster,
    artifactFiles: artifacts.map((artifact) => artifact.file),
  });
  const observerPayloads = [];
  const observers = CORPUS_OBSERVER_FILES.map(({ source, target }) => {
    const siteSource = CORPUS_OBSERVER_SITE_SOURCES.get(source);
    const canonicalPath = siteSource
      ? path.join(REPO_ROOT, siteSource)
      : path.join(PORTABLE_CORPUS_DIR, source);
    const sourceContent = fs.readFileSync(canonicalPath);
    const content = source === OBSERVER_WORKFLOW_SOURCE
      ? Buffer.from(renderObserverSparseCheckouts(sourceContent.toString('utf8')), 'utf8')
      : sourceContent;
    observerPayloads.push({ source, content });
    return { source, target, sha256: sha256(content) };
  });
  const siteRuntimePaths = collectSiteRuntimePaths([
    ...artifactContents,
    ...observerPayloads
      .filter(({ source }) => /\.ya?ml$/.test(source))
      .map(({ content }) => content.toString('utf8')),
  ]);
  const contract = {
    schemaVersion: 1,
    generatedBy: 'frontaliere-si-o-no/scripts/generate-crawler-group-workflows.mjs',
    generatorSha256,
    sourceRepository: SITE_REPOSITORY,
    sourceRef: source.sourceRef,
    sourceCommit: source.sourceCommit,
    sourceCommitVerified: false,
    artifactObservation: {
      generatorSha256,
      sourceRef: source.sourceRef,
      sourceCommit: source.sourceCommit,
    },
    groupCount: GROUP_COUNT,
    artifactCount: artifacts.length,
    observerCount: observers.length,
    crawlerCount: crawlerMembers.length,
    crawlerRosterCardinality,
    crawlerGeneration: {
      mode: 'shadow',
      rosterPath: CRAWLER_ROSTER_PATH,
      rosterDigest: groupResults.generationRoster.digest,
      artifactRetentionDays: CRAWLER_GENERATION_ARTIFACT_RETENTION_DAYS,
      dispatchesTranslation: false,
    },
    siteRuntimePaths,
    observers,
    checkout: {
      attempts: 2,
      backoffSeconds: CROSS_REPO_BACKOFF_SECONDS,
      retryScope: 'checkout-before-logic-only',
      reporter: 'corpus-issue-github-token',
      excludedBuckets: excluded.map((bucket) => bucket.id),
      excludedMb: excluded.reduce((sum, bucket) => sum + bucket.mb, 0),
      treeMb: bucketTable.treeMb,
    },
    artifacts,
  };
  const attestedContract = preserveSourceCommitVerification(contract, contractPath);
  // Lockstep (#9621): ogni famiglia emessa deve essere una mappa del trasporto,
  // che la registra come voce `identical` del loop-sync manifest del corpus.
  // Una famiglia nuova emessa senza mappa non verrebbe ne' copiata ne' censita:
  // fallisci qui, prima di scrivere, invece di lasciarla al censimento notturno.
  assertEmittedFamiliesRegistered({
    emittedSitePaths: emittedCorpusSitePaths({ workflowFiles: [...workflowPayloads.keys()], observerPayloads }),
    registeredSitePaths: registeredCorpusSitePaths(crawlerWorkflowFilesFromContract(attestedContract)),
  });
  assertWorkflowSizeBudget([...workflowPayloads].map(([fileName, content]) => ({ file: path.join(path.relative(REPO_ROOT, outDir), fileName), content })));
  if (write) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.mkdirSync(path.dirname(contractPath), { recursive: true });
    for (const [fileName, content] of workflowPayloads) {
      writeFileAtomic(path.join(outDir, fileName), content);
    }
    for (const { source, content } of observerPayloads) {
      const outputPath = path.join(outDir, source);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      writeFileAtomic(outputPath, content);
    }
    writeJsonAtomic(contractPath, attestedContract);
  }
  return {
    artifacts,
    contract: attestedContract,
    translateContent,
    workflowContents: Object.fromEntries(workflowPayloads),
    observerContents: Object.fromEntries(observerPayloads.map(({ source, content }) => [source, content])),
  };
}

/** SitePath portabili di tutto cio' che il generatore emette per il corpus. */
function emittedCorpusSitePaths({ workflowFiles, observerPayloads }) {
  return [
    ...workflowFiles,
    ...observerPayloads.map(({ source }) => source),
    'contract.json',
  ].map((relative) => `${PORTABLE_CORPUS_SITE_PREFIX}${relative}`);
}

/**
 * Confronta l'albero portabile COMMITTATO con il registro lockstep derivato dal
 * suo contratto. Coglie un file aggiunto a mano (o da un generatore futuro)
 * sotto `.github/corpus-workflows/` che il trasporto non registrerebbe.
 */
export function checkPortableTreeLockstep({
  portableDir = PORTABLE_CORPUS_DIR,
  contract = loadJson(path.join(portableDir, 'contract.json')),
} = {}) {
  return diffEmittedFamiliesAgainstRegistry({
    emittedSitePaths: listPortableTreeSitePaths(portableDir),
    registeredSitePaths: registeredCorpusSitePaths(crawlerWorkflowFilesFromContract(contract)),
  });
}

/** Render every generated artifact without writing and report committed drift. */
export function checkGeneratedArtifacts({ profileRenderer = computeProfiledText } = {}) {
  const groupResults = generate({ profileRenderer, write: false });
  const logicArtifacts = generateCrawlerLogicArtifacts({ groupResults, write: false });
  const committedContract = loadJson(PORTABLE_CONTRACT_PATH);
  // Lo stesso divieto vale per il contratto gia' committato: `--check` e' il
  // controllo che si esegue prima del push.
  assertCommittedContractSource({ sourceCommit: committedContract.sourceCommit, sourceRef: committedContract.sourceRef }, {});
  const cross = generateCrossRepoExecutionArtifacts({
    groupResults,
    outDir: PORTABLE_CORPUS_DIR,
    contractPath: PORTABLE_CONTRACT_PATH,
    sourceCommit: committedContract.sourceCommit,
    sourceRef: committedContract.sourceRef,
    write: false,
  });
  const changed = [];
  for (const result of groupResults) {
    if (fs.readFileSync(result.filePath, 'utf8') !== result.content) changed.push(result.filePath);
  }
  for (const artifact of logicArtifacts) {
    const filePath = path.join(WORKFLOWS_DIR, artifact.fileName);
    if (fs.readFileSync(filePath, 'utf8') !== artifact.content) changed.push(filePath);
  }
  for (const [fileName, content] of Object.entries(cross.workflowContents)) {
    const filePath = path.join(PORTABLE_CORPUS_DIR, fileName);
    if (fs.readFileSync(filePath, 'utf8') !== content) changed.push(filePath);
  }
  for (const [source, content] of Object.entries(cross.observerContents)) {
    const filePath = path.join(PORTABLE_CORPUS_DIR, source);
    if (!fs.existsSync(filePath) || !fs.readFileSync(filePath).equals(content)) changed.push(filePath);
  }
  if (canonicalJson(loadJson(CRAWLER_GENERATION_ROSTER_PATH)) !== canonicalJson(groupResults.generationRoster)) {
    changed.push(CRAWLER_GENERATION_ROSTER_PATH);
  }
  // Il confronto ignora i campi di attestazione elencati in
  // `scripts/lib/crawler-contract-compare.mjs`: dipendono dal commit di `main`,
  // che cambia a ogni riattestazione dopo il merge. Il contenuto resta confrontato.
  if (!contractContentEquals(loadJson(PORTABLE_CONTRACT_PATH), cross.contract)) {
    changed.push(PORTABLE_CONTRACT_PATH);
  }
  const lockstep = checkPortableTreeLockstep({ portableDir: PORTABLE_CORPUS_DIR, contract: cross.contract });
  return { changed, lockstep, groupResults, logicArtifacts, cross };
}

export function generate({
  manifestPath = MANIFEST_PATH,
  baselinePath = BASELINE_PATH,
  outDir = WORKFLOWS_DIR,
  // Il default SEGUE outDir, non e' fisso su data/: generare in una cartella
  // di scratch (test, dry-run, ispezione) non deve poter riscrivere i pin del
  // repo. Ci sono gia' cascati i test di generate() qui accanto, che passano un
  // outDir temporaneo e nessun assignmentsPath.
  assignmentsPath = outDir === WORKFLOWS_DIR
    ? ASSIGNMENTS_PATH
    : path.join(outDir, 'crawler-group-assignments.json'),
  crawlerGenerationRosterPath = outDir === WORKFLOWS_DIR
    ? CRAWLER_GENERATION_ROSTER_PATH
    : path.join(outDir, 'crawler-generation-roster.json'),
  profileRenderer = computeProfiledText,
  write = true,
  // `--rebalance`: throw the pins away and re-derive membership with the global
  // bin-pack. Rewrites all 24 files by design — a deliberate, reviewed action,
  // never a side effect of adding or removing one crawler (#6482).
  rebalance = false,
  // The registry belongs to the committed manifest: a synthetic or scratch
  // manifest (tests, dry runs) has no quarantine unless the caller passes one.
  quarantinePath = manifestPath === MANIFEST_PATH ? QUARANTINE_PATH : null,
} = {}) {
  const { manifest } = loadJson(manifestPath);
  const baseline = loadJson(baselinePath);
  const medianMs = baseline.medianDurationMs;
  const quarantine = loadQuarantineRegistry(quarantinePath, { groupCount: GROUP_COUNT });
  const retired = new Set(Object.keys(quarantine?.retired ?? {}));

  // A retired crawler stays in the manifest (re-activating it is removing its
  // `retired` entry) but is not scheduled: it leaves its group like a removal.
  const crawlers = manifest.filter((c) => !retired.has(c.slug)).map((c) => {
    const baselineEntry = baseline.crawlers[c.file.replace(/^\.github\/workflows\//, '').replace(/\.yml$/, '')];
    const durationMs = baselineEntry ? baselineEntry.avgDurationMs : medianMs;
    return { ...c, durationMs };
  });
  const quarantineIndex = quarantine ? quarantine.group - 1 : -1;

  // Membership comes from the persisted pins, not from a fresh global
  // bin-pack — see the STABLE ASSIGNMENT block above (#6482). `--rebalance` is
  // the one path that still lets packGroups() decide, and it then overwrites
  // the pins with its result. With a quarantine registry the rebalance packs
  // everyone else into the other groups and keeps the quarantine group equal
  // to the registry.
  let pinned;
  if (!rebalance) {
    pinned = loadAssignments(assignmentsPath, GROUP_COUNT);
  } else if (quarantineIndex < 0) {
    pinned = packGroups(crawlers, GROUP_COUNT, medianMs).map((g) => g.members.map((m) => m.slug));
  } else {
    const quarantined = new Set(Object.keys(quarantine.members));
    pinned = packGroups(crawlers.filter((c) => !quarantined.has(c.slug)), GROUP_COUNT - 1, medianMs)
      .map((g) => g.members.map((m) => m.slug));
    pinned.splice(quarantineIndex, 0, crawlers.filter((c) => quarantined.has(c.slug)).map((c) => c.slug));
  }

  const { groups, assignments, added, removed, duplicatesDiscarded } = assignGroupsStable(
    crawlers,
    pinned,
    medianMs,
    {
      reservedGroupIndexes: quarantineIndex >= 0 ? [quarantineIndex] : [],
      groupMemberCaps: Object.fromEntries(
        Object.entries(CRAWLER_GROUP_ROSTER_CAPS).map(([group, cap]) => [Number(group) - 1, cap]),
      ),
    },
  );
  assertQuarantineMembership(quarantine, assignments, new Set(crawlers.map((c) => c.slug)));

  // Sanity: every crawler appears exactly once.
  const seen = new Set();
  for (const g of groups) {
    for (const m of g.members) {
      if (seen.has(m.slug)) throw new Error(`Duplicate crawler in groups: ${m.slug}`);
      seen.add(m.slug);
    }
  }
  if (seen.size !== crawlers.length) {
    throw new Error(`Group membership mismatch: ${seen.size} placed vs ${crawlers.length} input crawlers`);
  }
  for (const g of groups) {
    if (g.wallClockMs > SAFETY_CEILING_MS) {
      throw new Error(`Group wall-clock ${g.wallClockMs}ms exceeds safety ceiling ${SAFETY_CEILING_MS}ms`);
    }
  }
  // Validate every crawler identity and slice before the first generated file
  // is replaced. A malformed receipt roster must not leave a partial 24-group
  // render on disk.
  const generationRoster = crawlerGenerationRosterFromGroups(groups);

  const results = [];
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-group-render-'));
  try {
    groups.forEach((group, i) => {
      const groupIndex = i + 1;
      const needsPlaywright = group.members.some((m) =>
        m.prepSteps.some((s) => /playwright/i.test(s.name || '')),
      );
      const needsIgnoreScripts = group.members.some((m) =>
        m.prepSteps.some((s) => /^npm ci\b.*--ignore-scripts/.test(s.run || '')),
      );
      const fileName = `crawler-group-${String(groupIndex).padStart(2, '0')}.yml`;
      const filePath = path.join(outDir, fileName);
      const installCommand = existingCrawlerGroupInstallCommand(filePath)
        ?? (needsIgnoreScripts ? 'npm ci --ignore-scripts' : 'npm ci');
      const stagingPath = path.join(stagingDir, fileName);
      const renderGroup = (compactShell, tightShell = false) => {
        const obj = buildGroupWorkflowObject(groupIndex, group, needsPlaywright, installCommand, {
          quarantine: i === quarantineIndex
            ? { tolerated: toleratedQuarantineFailures(quarantine, group.members.map((m) => m.slug)) }
            : null,
          compactShell,
          tightShell,
        });
        const yamlBody = YAML.stringify(obj, { lineWidth: 0 });
        // Il preambolo scritto a mano sopra il marker AUTO-GENERATED sopravvive alla
        // rigenerazione: e' la nota che spiega perche' QUEL file e' speciale (il
        // pilota cross-repo di crawler-group-23), e riscriverla a mano a ogni giro e'
        // la stessa deriva che questa PR chiude. Il corpo resta rigenerato da zero.
        const preamble = extractManualPreamble(fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '');
        const fileContent = `${preamble}${workflowHeaderComment(groupIndex, group)}\n\n${yamlBody}`;
        fs.writeFileSync(stagingPath, fileContent, 'utf8');
        // Calcola il profilo su staging: tutti i 24 file sono renderizzati e
        // validati prima che una sola destinazione venga sostituita.
        const rendered = profileRenderer(stagingPath, npmScriptsForAnalyzer()).text;
        YAML.parse(rendered);
        return rendered;
      };
      let finalContent = renderGroup(false);
      // Adding a crawler can push a nearly-full group over the GitHub workflow
      // limit. Compact only the generated shell comments (never commands,
      // guards, exits or reporting) as a deterministic second rendering pass;
      // the normal-sized groups keep their existing, more readable output.
      if (Buffer.byteLength(finalContent, 'utf8') > GENERATED_WORKFLOW_SIZE_BUDGET_BYTES) {
        finalContent = renderGroup(true);
      }
      if (Buffer.byteLength(finalContent, 'utf8') > GENERATED_WORKFLOW_SIZE_BUDGET_BYTES) {
        // Keep the established compact rendering byte-identical for groups
        // that still fit. Tight aliases are a last bounded fallback for a
        // genuinely over-budget group, so adding one more member cannot turn
        // a valid workflow into an unrenderable one.
        finalContent = renderGroup(true, true);
      }
      results.push({
        fileName,
        filePath,
        groupIndex,
        memberCount: group.members.length,
        wallClockMs: group.wallClockMs,
        members: group.members.map((m) => m.slug),
        memberSpecs: group.members,
        content: finalContent,
      });
    });
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }

  results.assignmentsAdded = added;
  results.assignmentsRemoved = removed;
  results.assignmentsDuplicatesDiscarded = duplicatesDiscarded;
  results.retired = [...retired].filter((slug) => manifest.some((c) => c.slug === slug));
  results.generationRoster = generationRoster;
  assertWorkflowSizeBudget(results.map(({ filePath, content }) => ({ file: path.relative(REPO_ROOT, filePath), content })));
  if (write) {
    // Commit phase: render/validation is complete. Every individual replace is
    // atomic; a late render/parity error above leaves every destination intact.
    fs.mkdirSync(outDir, { recursive: true });
    writeJsonAtomic(assignmentsPath, assignmentsDoc(assignments));
    for (const result of results) writeFileAtomic(result.filePath, result.content);
    writeJsonAtomic(crawlerGenerationRosterPath, generationRoster);
  }
  return results;
}

/**
 * Rebuild the pin file from the COMMITTED crawler-group-*.yml files.
 *
 * The recovery path, and the way the pins were seeded in the first place: the
 * .yml files are the artefact that actually describes production, so when the
 * pins and the .yml disagree (a hand-edit like PR #6484, a rebase onto a branch
 * that touched a group, a pin file lost in a merge) the .yml wins and this
 * reads the truth back out of them. Reads the ordered `id: crawler-<slug>`
 * crawler launcher steps — the same identity the generator writes.
 */
export function extractAssignmentsFromWorkflows(outDir = WORKFLOWS_DIR) {
  const files = fs
    .readdirSync(outDir)
    .filter((f) => /^crawler-group-\d+\.yml$/.test(f))
    .sort();
  return files.map((f) => {
    const doc = YAML.parse(fs.readFileSync(path.join(outDir, f), 'utf8'));
    const jobKey = Object.keys(doc.jobs)[0];
    return (doc.jobs[jobKey].steps || [])
      .filter((s) => isCrawlerLaunchStep(s))
      .map((s) => /^crawler-launch-(.+)$/.exec(s.id))
      .filter(Boolean)
      .map((m) => m[1]);
  });
}

/** Write the pin file derived from the committed workflows. Returns the path. */
export function bootstrapAssignmentsFromWorkflows({
  outDir = WORKFLOWS_DIR,
  assignmentsPath = ASSIGNMENTS_PATH,
} = {}) {
  const groups = extractAssignmentsFromWorkflows(outDir);
  writeJsonAtomic(assignmentsPath, assignmentsDoc(groups));
  return { assignmentsPath, groups };
}

// CLI entry point
const isMain = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMain) {
  const check = process.argv.includes('--check');
  const bootstrap = process.argv.includes('--bootstrap-from-workflows');
  const rebalance = process.argv.includes('--rebalance');
  const crossRepoOutAt = process.argv.indexOf('--cross-repo-out-dir');
  const crossRepoContractAt = process.argv.indexOf('--cross-repo-contract');
  if (check && (bootstrap || rebalance || crossRepoOutAt >= 0 || crossRepoContractAt >= 0)) {
    throw new Error('--check cannot be combined with bootstrap, output or rebalance options');
  }
  if (bootstrap) {
    const { assignmentsPath, groups } = bootstrapAssignmentsFromWorkflows();
    console.log(`Pins rebuilt from the committed workflows -> ${assignmentsPath}`);
    console.log(`  ${groups.length} groups, ${groups.flat().length} crawlers`);
    process.exit(0);
  }
  if ((crossRepoOutAt >= 0) !== (crossRepoContractAt >= 0)) {
    throw new Error('--cross-repo-out-dir and --cross-repo-contract must be passed together');
  }
  if (check) {
    const { changed, lockstep } = checkGeneratedArtifacts();
    if (lockstep.unregistered.length > 0 || lockstep.unemitted.length > 0) {
      throw new Error([
        'Crawler family lockstep violated in .github/corpus-workflows/:',
        ...lockstep.unregistered.map((sitePath) => `  unregistered committed family: ${sitePath}`),
        ...lockstep.unemitted.map((sitePath) => `  registered but missing: ${sitePath}`),
        'Register the family in scripts/ci/prepare-crawler-workflow-corpus-sync.mjs or remove the file.',
      ].join('\n'));
    }
    if (changed.length > 0) {
      throw new Error(`Generated crawler artifacts are stale:\n${changed.map((filePath) => `  ${path.relative(REPO_ROOT, filePath)}`).join('\n')}`);
    }
    console.log(`Crawler family lockstep: ${listPortableTreeSitePaths(PORTABLE_CORPUS_DIR).length} emitted files, 0 unregistered.`);
    console.log('Generated crawler artifacts are up to date; wrote nothing.');
    process.exit(0);
  }
  // La generazione per il corpus legge il gruppo locale come sorgente ma non
  // deve riscriverlo: i due repo hanno PR/branch indipendenti e un export non
  // e' autorizzato a portarsi dietro un diff locale accidentale (es. stale pin).
  // Entrambi i rami scrivono un contratto: nessuno dei due puo' prendere la
  // provenienza sintetica di una pull request (vedi assertCommittedContractSource).
  const source = assertCommittedContractSource(resolveCrawlerContractSource());
  const results = generate({ rebalance, write: crossRepoOutAt < 0 });
  generateCrawlerLogicArtifacts({ groupResults: results, write: crossRepoOutAt < 0 });
  if (crossRepoOutAt >= 0) {
    const outDir = path.resolve(process.argv[crossRepoOutAt + 1]);
    const contractPath = path.resolve(process.argv[crossRepoContractAt + 1]);
    const cross = generateCrossRepoExecutionArtifacts({
      groupResults: results,
      outDir,
      contractPath,
      sourceCommit: source.sourceCommit,
      sourceRef: source.sourceRef,
    });
    console.log(`Generated ${cross.artifacts.length} standalone corpus workflows -> ${outDir}`);
    console.log(`Cross-repo contract -> ${contractPath}`);
    console.log(`Cross-repo source -> ${cross.contract.sourceRef}@${cross.contract.sourceCommit}`);
  } else {
    const cross = generateCrossRepoExecutionArtifacts({
      groupResults: results,
      outDir: PORTABLE_CORPUS_DIR,
      contractPath: PORTABLE_CONTRACT_PATH,
      sourceCommit: source.sourceCommit,
      sourceRef: source.sourceRef,
    });
    console.log(`Generated ${cross.artifacts.length} portable corpus workflows -> ${PORTABLE_CORPUS_DIR}`);
    console.log(`Cross-repo source -> ${cross.contract.sourceRef}@${cross.contract.sourceCommit}`);
  }
  if (rebalance) {
    console.log('⚠️  --rebalance: membership re-derived from scratch — expect all 24 files to change.');
  }
  for (const slug of results.assignmentsRemoved) console.log(`  - unassigned (gone from the manifest): ${slug}`);
  for (const slug of results.assignmentsAdded) console.log(`  + newly assigned: ${slug}`);
  for (const slug of results.assignmentsDuplicatesDiscarded) console.log(`  ! duplicate pin discarded (kept first occurrence): ${slug}`);
  console.log(`Generated ${results.length} group workflows:`);
  for (const r of results) {
    console.log(`  ${r.fileName}: ${r.memberCount} crawlers, ~${Math.round(r.wallClockMs / 60000)}min wall-clock`);
  }
}
