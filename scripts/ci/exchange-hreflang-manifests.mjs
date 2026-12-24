#!/usr/bin/env node
/**
 * exchange-hreflang-manifests — wait until all four same-run hreflang manifests
 * are published, then download the three this leg does not own.
 *
 * Contract and rationale of the manifest: scripts/lib/hreflang-index-manifest.mjs.
 *
 * Where it runs: deploy.yml `build-locale` for IT (the Pages artifact is made
 * there), and deploy-publish.yml for non-IT source artifacts after the source
 * build has completed. Both paths use the same attempt-aware exchange.
 *
 * Why artifacts and not actions/cache. Run 41088323300 lost three legs after
 * more than two hours of build: `actions/cache/restore` reported a cache hit,
 * GitHub then answered `Egress is over the account limit`, and the action turned
 * that into a warning plus a miss. A cache is best-effort by contract, offers no
 * retry a workflow can drive, and can be evicted; this manifest is mandatory.
 * Artifacts are readable with the job token, so the retry lives here.
 *
 * Why the barrier ends at a point of the job and not after a duration. The legs
 * start together but reach this step far apart, and the gap follows their
 * incremental cache hits: run 41119148516 published en at 21:19 and it at 22:21,
 * two minutes after a fixed 60-minute wait had expired and taken the other legs
 * with it. That wait had already gone from 15 to 60 minutes (#15173) and then to
 * 120 (#16148): no fixed duration fits a gap that moves. A leg that died is caught
 * by the sibling check, so the only real limit is the job budget.
 *
 * Which attempt a manifest belongs to. Every leg of an attempt publishes under
 * that attempt, so no leg judges a sibling against a different snapshot. The one
 * exception is a sibling that already succeeded in an earlier attempt: "Re-run
 * failed jobs" does not run it again, and its shard is the one that shipped, so
 * its manifest is the correct one. Reading only the current attempt would leave a
 * rerun waiting for a file nobody will ever write. The job list does not name
 * that earlier attempt by itself: GitHub lists such a leg again under the new
 * attempt, with a new job id and `run_attempt` of the rerun. Only its times and
 * runner are those of the execution it copies, so the whole history is read
 * (`filter=all`) and a copy is traced to the lowest attempt with the same ones.
 * Run 46080670242 waited 111 minutes for en under attempt 2 until the deadline.
 *
 * Failure model
 *   - Listing or download errors are transient: retried inside a bounded budget.
 *   - Unreadable manifest content is not: an artifact is immutable, so a second
 *     download returns the same bytes. It fails at once.
 *   - Exhausting a budget fails the leg. A missing manifest must never be read
 *     as an unknown member, or one shard would publish a different graph.
 *
 * Usage (env: GH_TOKEN, GH_REPO, HREFlANG_RUN_ID, HREFlANG_RUN_ATTEMPT,
 * HREFlANG_BUILD_LOCALE, HREFlANG_JOB_START_EPOCH, optional
 * HREFLANG_QUOTA_REVERT_THRESHOLD, HREFLANG_QUOTA_REVERT_POLL_MS,
 * HREFLANG_QUOTA_REMAINING_FLOOR_PERCENT):
 *   node scripts/ci/exchange-hreflang-manifests.mjs
 *     [--manifest-dir .cache/hreflang-index-manifest]
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { MANIFEST_LOCALES, parseHreflangManifest } from '../lib/hreflang-index-manifest.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { buildLocaleFromJobName } from './lib/deploy-job-failure-signature.mjs';

const execFileAsync = promisify(execFile);

// Minutes after the job start by which the slowest leg must have published. The
// rest of the 360-minute job covers the download budget below and the it leg's
// post-barrier work (7 minutes in run 51521584965, 26 at most over 16 runs since
// publishing moved to deploy-publish). At 260 the en manifest of that run landed
// at minute 244: a slower runner would have failed the whole deploy.
export const BARRIER_JOB_ELAPSED_MS = 300 * 60_000;
// A leg can wait for hours here, so the poll stays gentle on the shared token
// quota. A manifest seen 30 s late costs nothing next to the wait itself.
export const DEFAULT_POLL_MS = 30_000;
// Shared by the three downloads, so the step has one known upper bound.
export const DEFAULT_DOWNLOAD_BUDGET_MS = 20 * 60_000;
// Three explicit rate-limit poll failures are enough evidence to stop spending
// the fast polling budget. The fallback is deliberately slower and bounded by
// the same job deadline; it protects the shared GitHub API token without
// turning a transient response into a successful exchange.
export const HREFLANG_QUOTA_REVERT_THRESHOLD = 3;
export const HREFLANG_QUOTA_REVERT_POLL_MS = 2 * 60_000;
export const HREFLANG_QUOTA_REMAINING_FLOOR_PERCENT = 10;

const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 60_000;
const API_TIMEOUT_MS = 30_000;
// A throttled transfer stalls instead of failing, so each try needs its own end.
const DOWNLOAD_TIMEOUT_MS = 3 * 60_000;
const GH_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const JOBS_PAGE_SIZE = 100;
const TERMINAL_FAILURE_CONCLUSIONS = new Set(['failure', 'cancelled', 'timed_out']);

export class ManifestExchangeError extends Error {}

export function manifestArtifactName(locale, runId, runAttempt) {
  return `hreflang-index-manifest-${locale}-${runId}-${runAttempt}`;
}

export function describeError(error) {
  if (error?.killed) return 'timed out';
  const stderr = String(error?.stderr || '').trim();
  const detail = stderr || String(error?.message || error);
  return detail.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) || 'unknown error';
}

function isRateLimitSnapshot(value) {
  return Number.isSafeInteger(value?.remaining)
    && value.remaining >= 0
    && Number.isSafeInteger(value?.limit)
    && value.limit > 0;
}

/** Parse `gh api --include` without treating response headers as JSON. */
export function parseGhApiResponse(output) {
  const text = String(output ?? '');
  const statuses = [...text.matchAll(/^HTTP\/\S+[^\r\n]*$/gm)];
  if (statuses.length === 0) return { body: text, rateLimit: null };

  const start = statuses.at(-1).index ?? 0;
  const response = text.slice(start);
  const separator = response.match(/\r?\n\r?\n/);
  if (!separator || separator.index === undefined) return { body: text, rateLimit: null };

  const headerText = response.slice(0, separator.index);
  const headers = new Map();
  for (const line of headerText.split(/\r?\n/).slice(1)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  const remaining = Number(headers.get('x-ratelimit-remaining'));
  const limit = Number(headers.get('x-ratelimit-limit'));
  const rateLimit = isRateLimitSnapshot({ remaining, limit }) ? { remaining, limit } : null;
  return {
    body: response.slice(separator.index + separator[0].length),
    rateLimit,
  };
}

function normalizeGhResponse(response) {
  if (typeof response === 'string') return { body: response, rateLimit: null };
  if (response && typeof response.body === 'string') return response;
  return { body: String(response ?? ''), rateLimit: null };
}

function rateLimitFromError(error) {
  if (isRateLimitSnapshot(error?.rateLimit)) return error.rateLimit;
  const stdout = parseGhApiResponse(error?.stdout).rateLimit;
  if (stdout) return stdout;
  return parseGhApiResponse(error?.stderr).rateLimit;
}

export function isRateLimitError(error) {
  const detail = [error?.message, error?.stderr, error?.stdout]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  return /\b(?:api\s+)?rate[- ]limit(?:ed|ing)?\b|\bsecondary\s+rate[- ]limit\b|\babuse[- ]detection\b|\bhttp\s+429\b/.test(detail);
}

async function readGhJson({ gh, args, timeoutMs, onRateLimit }) {
  try {
    const response = normalizeGhResponse(await gh(args, timeoutMs));
    onRateLimit?.(response.rateLimit);
    return JSON.parse(response.body);
  } catch (error) {
    onRateLimit?.(rateLimitFromError(error));
    throw error;
  }
}

export async function isPublished({ gh, repo, runId, name, onRateLimit }) {
  const url = `repos/${repo}/actions/runs/${runId}/artifacts?name=${encodeURIComponent(name)}`;
  const { artifacts = [] } = await readGhJson({
    gh,
    args: ['api', '-X', 'GET', url],
    timeoutMs: API_TIMEOUT_MS,
    onRateLimit,
  });
  return artifacts.some((artifact) => artifact?.name === name && artifact?.expired === false);
}

// Every attempt of every job, because a copy is only recognisable next to the
// entry it copies. A short list could hide that entry, so it counts as a failed
// poll and is never used.
export async function readJobs({ gh, repo, runId, onRateLimit }) {
  const all = [];
  for (let page = 1; ; page += 1) {
    const url = `repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=${JOBS_PAGE_SIZE}&page=${page}`;
    const { jobs = [], total_count: total = 0 } = await readGhJson({
      gh,
      args: ['api', '-X', 'GET', url],
      timeoutMs: API_TIMEOUT_MS,
      onRateLimit,
    });
    all.push(...jobs);
    if (all.length >= total && jobs.length < JOBS_PAGE_SIZE) return all;
    if (jobs.length === 0) throw new Error(`incomplete job list: ${all.length} of ${total}`);
  }
}

// The newest attempt decides, whatever order the API lists the job entries in.
export function latestLocaleJob(locale, jobs) {
  return jobs
    .filter((candidate) => buildLocaleFromJobName(candidate?.name) === locale)
    .reduce((latest, candidate) => (
      !latest || Number(candidate?.run_attempt) > Number(latest?.run_attempt) ? candidate : latest
    ), null);
}

// The attempt in which a successful job really ran. A job that "Re-run failed
// jobs" did not execute keeps name, times and runner of the original entry. An
// entry without both times proves nothing and keeps its own attempt.
function executedAttempt(job, jobs) {
  const attempts = jobs
    .filter((candidate) => job.started_at && job.completed_at
      && candidate?.name === job.name
      && candidate.conclusion === 'success'
      && candidate.started_at === job.started_at
      && candidate.completed_at === job.completed_at
      && candidate.runner_id === job.runner_id)
    .map((candidate) => Number(candidate.run_attempt));
  return Math.min(Number(job.run_attempt), ...attempts);
}

export function manifestAttemptOf(locale, jobs, runAttempt) {
  const job = latestLocaleJob(locale, jobs);
  if (job?.conclusion !== 'success') return String(runAttempt);
  const attempt = executedAttempt(job, jobs);
  return attempt >= 1 && attempt < Number(runAttempt) ? String(attempt) : String(runAttempt);
}

async function firstMissingLocale({ gh, repo, runId, runAttempt, jobs, published, onRateLimit }) {
  for (const locale of MANIFEST_LOCALES) {
    // Decided on every poll: a job list can show a rerun only after the first read.
    const attempt = manifestAttemptOf(locale, jobs, runAttempt);
    if (published.get(locale) === attempt) continue;
    published.delete(locale);
    const name = manifestArtifactName(locale, runId, attempt);
    if (!(await isPublished({ gh, repo, runId, name, onRateLimit }))) return locale;
    published.set(locale, attempt);
  }
  return null;
}

function createQuotaGuard({
  pollMs,
  revertPollMs,
  revertThreshold,
  remainingFloorPercent,
  log,
}) {
  if (!Number.isSafeInteger(pollMs) || pollMs <= 0) {
    throw new ManifestExchangeError(`invalid hreflang poll interval: ${pollMs}`);
  }
  if (!Number.isSafeInteger(revertPollMs) || revertPollMs <= pollMs) {
    throw new ManifestExchangeError(`invalid hreflang quota revert poll interval: ${revertPollMs}`);
  }
  if (!Number.isSafeInteger(revertThreshold) || revertThreshold < 3) {
    throw new ManifestExchangeError(`invalid hreflang quota revert threshold: ${revertThreshold}`);
  }
  if (!Number.isSafeInteger(remainingFloorPercent) || remainingFloorPercent <= 0 || remainingFloorPercent >= 100) {
    throw new ManifestExchangeError(`invalid hreflang quota remaining floor: ${remainingFloorPercent}`);
  }

  let currentPollMs = pollMs;
  let polls = 0;
  let rateLimitWarnings = 0;
  let latestRateLimit = null;
  let reverted = false;
  let revertReason = null;

  const revertPolling = (reason) => {
    if (reverted) return;
    reverted = true;
    revertReason = reason;
    currentPollMs = revertPollMs;
    log(`::warning::same-run hreflang quota guard activated: ${reason}; polling ${pollMs}ms -> ${currentPollMs}ms`);
  };

  return {
    recordPoll() {
      polls += 1;
    },
    observeRateLimit(snapshot) {
      if (!isRateLimitSnapshot(snapshot)) return;
      latestRateLimit = snapshot;
      const percent = (snapshot.remaining / snapshot.limit) * 100;
      if (percent < remainingFloorPercent) {
        revertPolling(
          `x-ratelimit-remaining=${snapshot.remaining}/${snapshot.limit} (${percent.toFixed(2)}%) < ${remainingFloorPercent}%`,
        );
      }
    },
    recordRateLimitWarning(detail) {
      rateLimitWarnings += 1;
      if (rateLimitWarnings >= revertThreshold) {
        revertPolling(`${rateLimitWarnings} rate-limit barrier poll warnings (threshold ${revertThreshold})`);
      }
      return detail;
    },
    pollInterval() {
      return currentPollMs;
    },
    summary() {
      const remainingPercent = latestRateLimit
        ? (latestRateLimit.remaining / latestRateLimit.limit) * 100
        : null;
      return {
        polls,
        rateLimitWarnings,
        revertThreshold,
        remainingFloorPercent,
        latestRateLimitRemaining: latestRateLimit?.remaining ?? null,
        latestRateLimitLimit: latestRateLimit?.limit ?? null,
        latestRateLimitPercent: remainingPercent === null ? null : Number(remainingPercent.toFixed(2)),
        pollingReverted: reverted,
        revertReason,
        pollMs,
        activePollMs: currentPollMs,
        revertPollMs,
      };
    },
  };
}

function emitQuotaTelemetry({ quota, log, summaryFile }) {
  const summary = quota.summary();
  const serialized = JSON.stringify(summary);
  log(`::notice::same-run hreflang quota telemetry: ${serialized}`);
  if (!summaryFile) return;
  try {
    fs.appendFileSync(summaryFile, `### Same-run hreflang quota telemetry\n\n\`\`\`json\n${serialized}\n\`\`\`\n`);
  } catch (error) {
    log(`::warning::same-run hreflang quota telemetry summary unavailable: ${describeError(error)}`);
  }
}

// Only this attempt counts: on a rerun an older failed entry can still be the
// newest one listed for a leg that is about to run again. A leg nobody reruns
// then costs the wait up to the deadline, which stays bounded.
function terminatedLocaleJob(jobs, runAttempt) {
  const job = MANIFEST_LOCALES
    .map((locale) => latestLocaleJob(locale, jobs))
    .find((candidate) => Number(candidate?.run_attempt) === Number(runAttempt)
      && TERMINAL_FAILURE_CONCLUSIONS.has(candidate?.conclusion));
  return job?.name ?? null;
}

/**
 * Block until the four manifests of this run attempt are published. One failed
 * API read must not end a leg that has already built for two hours, so an
 * unreadable poll only counts as "not complete yet".
 *
 * @returns {Promise<Map<string, string>>} locale → attempt of its manifest.
 */
export async function waitForManifestSet({
  gh,
  repo,
  runId,
  runAttempt,
  deadline,
  pollMs = DEFAULT_POLL_MS,
  quotaRevertThreshold = HREFLANG_QUOTA_REVERT_THRESHOLD,
  quotaRevertPollMs = HREFLANG_QUOTA_REVERT_POLL_MS,
  quotaRemainingFloorPercent = HREFLANG_QUOTA_REMAINING_FLOOR_PERCENT,
  now = Date.now,
  sleep,
  log = console.log,
  quotaSummaryFile,
}) {
  const quota = createQuotaGuard({
    pollMs,
    revertPollMs: quotaRevertPollMs,
    revertThreshold: quotaRevertThreshold,
    remainingFloorPercent: quotaRemainingFloorPercent,
    log,
  });
  const published = new Map();
  let waitingFor = 'the first poll';
  try {
    for (;;) {
      quota.recordPoll();
      try {
        const jobs = await readJobs({
          gh,
          repo,
          runId,
          onRateLimit: (snapshot) => quota.observeRateLimit(snapshot),
        });
        const missing = await firstMissingLocale({
          gh,
          repo,
          runId,
          runAttempt,
          jobs,
          published,
          onRateLimit: (snapshot) => quota.observeRateLimit(snapshot),
        });
        if (missing === null) {
          log('✓ complete same-run hreflang manifest set is available');
          return published;
        }
        waitingFor = missing;
        // A sibling that has terminated cannot publish its manifest. Stop now, so
        // the rearm job classifies the failed leg itself instead of three
        // misleading barrier timeouts after the readiness budget expires.
        const failed = terminatedLocaleJob(jobs, runAttempt);
        if (failed) {
          throw new ManifestExchangeError(
            `same-run hreflang manifest barrier aborted: ${failed} terminated before publishing its manifest`,
          );
        }
      } catch (error) {
        if (error instanceof ManifestExchangeError) throw error;
        const detail = describeError(error);
        if (isRateLimitError(error)) quota.recordRateLimitWarning(detail);
        log(`::warning::same-run hreflang manifest barrier poll failed: ${detail}`);
      }
      if (now() >= deadline) {
        throw new ManifestExchangeError(`same-run hreflang manifest barrier timed out waiting for ${waitingFor}`);
      }
      await sleep(quota.pollInterval());
    }
  } finally {
    emitQuotaTelemetry({ quota, log, summaryFile: quotaSummaryFile });
  }
}

function readForeignManifest(file, locale, runId) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new ManifestExchangeError(`invalid same-run hreflang manifest ${locale}: ${describeError(error)}`);
  }
  const parsed = parseHreflangManifest(text, locale);
  if ('error' in parsed) {
    throw new ManifestExchangeError(`invalid same-run hreflang manifest ${locale}: ${parsed.error}`);
  }
  if (!parsed.runId || parsed.runId !== String(runId)) {
    throw new ManifestExchangeError(
      `foreign same-run hreflang manifest ${locale}: runId=${parsed.runId || '<missing>'}, expected=${runId}`,
    );
  }
}

/**
 * Download one sibling manifest into `manifestDir/<locale>.json`. The final path
 * appears only after validation, so a partial transfer is never visible to the
 * rewrite pass.
 *
 * @returns {Promise<number>} the number of tries used.
 */
export async function downloadManifest({
  gh,
  repo,
  runId,
  manifestAttempt,
  locale,
  manifestDir,
  deadline,
  now = Date.now,
  sleep,
  log = console.log,
}) {
  const name = manifestArtifactName(locale, runId, manifestAttempt);
  const unavailable = (tries, reason) => new ManifestExchangeError(
    `same-run hreflang manifest unavailable after ${tries} tries: ${locale} (${reason})`,
  );
  for (let attempt = 1; ; attempt += 1) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) throw unavailable(attempt - 1, 'download budget exhausted');
    const dir = fs.mkdtempSync(path.join(manifestDir, `.download-${locale}-`));
    try {
      await gh(
        ['run', 'download', String(runId), '--repo', repo, '--name', name, '--dir', dir],
        Math.min(DOWNLOAD_TIMEOUT_MS, remainingMs),
      );
      if (now() >= deadline) throw unavailable(attempt, 'download budget exhausted');
      const file = path.join(dir, `${locale}.json`);
      readForeignManifest(file, locale, runId);
      fs.renameSync(file, path.join(manifestDir, `${locale}.json`));
      return attempt;
    } catch (error) {
      if (error instanceof ManifestExchangeError) throw error;
      const delay = Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 1), BACKOFF_MAX_MS);
      if (now() + delay >= deadline) throw unavailable(attempt, describeError(error));
      log(`::warning::same-run hreflang manifest ${locale}: try ${attempt} failed (${describeError(error)}), retrying in ${Math.round(delay / 1000)}s`);
      await sleep(delay);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** Barrier first, then every sibling manifest. Exported for tests. */
export async function exchangeHreflangManifests({
  gh,
  repo,
  runId,
  runAttempt,
  buildLocale,
  manifestDir,
  jobStartEpoch,
  barrierJobElapsedMs = BARRIER_JOB_ELAPSED_MS,
  pollMs = DEFAULT_POLL_MS,
  quotaRevertThreshold = HREFLANG_QUOTA_REVERT_THRESHOLD,
  quotaRevertPollMs = HREFLANG_QUOTA_REVERT_POLL_MS,
  quotaRemainingFloorPercent = HREFLANG_QUOTA_REMAINING_FLOOR_PERCENT,
  downloadBudgetMs = DEFAULT_DOWNLOAD_BUDGET_MS,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  log = console.log,
  quotaSummaryFile,
}) {
  if (!MANIFEST_LOCALES.includes(buildLocale)) {
    throw new ManifestExchangeError(`unknown hreflang build locale: ${buildLocale || '<missing>'}`);
  }
  for (const [label, value] of Object.entries({ repo, runId, runAttempt, jobStartEpoch })) {
    if (!value) throw new ManifestExchangeError(`missing hreflang manifest exchange input: ${label}`);
  }
  const jobStartMs = Number(jobStartEpoch) * 1000;
  if (!Number.isSafeInteger(jobStartMs) || jobStartMs <= 0) {
    throw new ManifestExchangeError(`invalid hreflang job start epoch: ${jobStartEpoch}`);
  }
  const attempts = await waitForManifestSet({
    gh,
    repo,
    runId,
    runAttempt,
    deadline: jobStartMs + barrierJobElapsedMs,
    pollMs,
    quotaRevertThreshold,
    quotaRevertPollMs,
    quotaRemainingFloorPercent,
    now,
    sleep,
    log,
    quotaSummaryFile,
  });

  fs.mkdirSync(manifestDir, { recursive: true });
  const deadline = now() + downloadBudgetMs;
  for (const locale of MANIFEST_LOCALES) {
    if (locale === buildLocale) continue;
    const manifestAttempt = attempts.get(locale);
    const tries = await downloadManifest({ gh, repo, runId, manifestAttempt, locale, manifestDir, deadline, now, sleep, log });
    log(`✓ same-run hreflang manifest ${locale} downloaded (${tries} ${tries === 1 ? 'try' : 'tries'})`);
  }
}

export async function runGh(args, timeoutMs) {
  const api = args[0] === 'api';
  const command = api ? ['api', '--include', ...args.slice(1)] : args;
  try {
    const { stdout } = await execFileAsync('gh', command, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: GH_MAX_BUFFER_BYTES,
    });
    return api ? parseGhApiResponse(stdout) : stdout;
  } catch (error) {
    if (api) {
      const rateLimit = rateLimitFromError(error);
      if (rateLimit) error.rateLimit = rateLimit;
    }
    throw error;
  }
}

function parseIntegerEnv(name, fallback, { min, max }) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ManifestExchangeError(`invalid ${name}: ${raw}`);
  }
  return value;
}

function parseArgs(argv) {
  const args = { manifestDir: '.cache/hreflang-index-manifest' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--manifest-dir') args.manifestDir = argv[++i];
    else throw new ManifestExchangeError(`unknown argument: ${argv[i]}`);
  }
  return args;
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    const { manifestDir } = parseArgs(process.argv.slice(2));
    await exchangeHreflangManifests({
      gh: runGh,
      repo: process.env.GH_REPO,
      runId: process.env.HREFlANG_RUN_ID,
      runAttempt: process.env.HREFlANG_RUN_ATTEMPT,
      buildLocale: process.env.HREFlANG_BUILD_LOCALE,
      jobStartEpoch: process.env.HREFlANG_JOB_START_EPOCH,
      manifestDir: path.resolve(manifestDir),
      quotaRevertThreshold: parseIntegerEnv(
        'HREFLANG_QUOTA_REVERT_THRESHOLD',
        HREFLANG_QUOTA_REVERT_THRESHOLD,
        { min: 3, max: 100 },
      ),
      quotaRevertPollMs: parseIntegerEnv(
        'HREFLANG_QUOTA_REVERT_POLL_MS',
        HREFLANG_QUOTA_REVERT_POLL_MS,
        { min: DEFAULT_POLL_MS + 1, max: 15 * 60_000 },
      ),
      quotaRemainingFloorPercent: parseIntegerEnv(
        'HREFLANG_QUOTA_REMAINING_FLOOR_PERCENT',
        HREFLANG_QUOTA_REMAINING_FLOOR_PERCENT,
        { min: 1, max: 99 },
      ),
      quotaSummaryFile: process.env.GITHUB_STEP_SUMMARY,
    });
  } catch (error) {
    if (!(error instanceof ManifestExchangeError)) throw error;
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
