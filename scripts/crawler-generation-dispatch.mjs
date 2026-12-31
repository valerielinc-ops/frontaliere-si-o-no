#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { corpusGitHubPatFailure, readCorpusGitHubPat } from './lib/corpus-github-pat.mjs';
import { cancelReaderWithDeadline } from './lib/bounded-response-body.mjs';
import { assertSafeRunnerReportOutput } from './lib/crawler-generation-receipt.mjs';
import { createCrawlerGenerationRelayGrantPublisher } from '../functions/src/crawlerGenerationRelayGrantPublisher.mjs';
import {
  CALLER_REPOSITORY,
  CRAWLER_GENERATION_DISPATCH_REF_PREFIX,
  CRAWLER_GENERATION_DISPATCH_STATUSES,
  CRAWLER_GENERATION_GITHUB_API_VERSION,
  GROUP_IDS,
  MAX_SENTINEL_BYTES,
  canonicalJson,
  createCrawlerGenerationSentinel,
  crawlerGenerationDispatchRef,
  crawlerGenerationRunName,
  crawlerGenerationSentinelWorkflowIdentity,
  crawlerGenerationWorkflowIdentity,
  isCrawlerGenerationToken,
  SITE_REPOSITORY,
  validateCrawlerGenerationSentinel,
  validateCrawlerGenerationWorkflowRun,
} from './lib/crawler-generation-contract.mjs';
import {
  deriveCrawlerGroupIdsFromContract,
  isCrawlerGroupId,
} from './lib/crawler-generation-group-ids.mjs';
import {
  CRAWLER_ROSTER_PATH,
  validateCrawlerRosterCardinalityDeclaration,
} from './lib/crawler-contract-cardinality.mjs';

export const GITHUB_API_VERSION = CRAWLER_GENERATION_GITHUB_API_VERSION;
const OBSERVER_WORKFLOW_FILE = 'crawler-generation-observer-shadow.yml';
const OBSERVER_TARGET = `.github/workflows/${OBSERVER_WORKFLOW_FILE}`;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_RECONCILIATION_PAGES = 10;
const MAX_RECONCILIATION_ATTEMPTS = 6;
const RECONCILIATION_DELAY_MS = 3_000;
export const DIRECT_RUN_HYDRATION_BACKOFF_MS = Object.freeze([250, 500, 1_000, 2_000, 3_000]);
export const DIRECT_RUN_HYDRATION_TIMEOUT_MS = 10_000;
const PREFLIGHT_READ_ATTEMPTS = 3;
const PREFLIGHT_READ_CONCURRENCY = 4;
const PREFLIGHT_READ_DELAY_MS = 250;
const MAX_PREFLIGHT_READ_DELAY_MS = 5_000;
const MAX_SITE_CONTRACT_HISTORY_CANDIDATES = 32;
// Site -> corpus workflow delivery is asynchronous. Give the corpus mirror a
// bounded window to catch up after a trusted lineage-only skew; never turn a
// mismatch into readiness without rereading the pinned tree and its hashes.
export const PREFLIGHT_ALIGNMENT_BACKOFF_MS = Object.freeze([
  30_000, 60_000, 120_000, 180_000,
]);
export const LEGACY_DISPATCH_POST_ATTEMPTS = 3;
export const LEGACY_DISPATCH_RETRY_DELAY_MS = 2_000;
const COMMIT_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ACCEPTED_STATUSES = new Set(['direct', 'reconciled_transport_error']);
const DISPATCH_STATUS_SET = new Set(CRAWLER_GENERATION_DISPATCH_STATUSES);
const ORCHESTRATOR_WORKFLOW_PATH = '.github/workflows/orchestrate-crawlers.yml';
const SITE_CONTRACT_PATH = '.github/corpus-workflows/contract.json';
const TERMINAL_CONCLUSIONS = new Set([
  'success', 'failure', 'cancelled', 'timed_out', 'action_required',
  'neutral', 'skipped', 'stale', 'startup_failure',
]);
export const CRAWLER_GENERATION_REF_RETENTION_MS = 24 * 60 * 60 * 1_000;
export const MAX_CRAWLER_GENERATION_REAPER_CANDIDATES = 4;
export const DISPATCH_REF_CONFLICT_BACKOFF_MS = Object.freeze([250, 500, 1_000, 2_000]);
// The dispatch PAT shares its 5,000/h bucket with the corpus CI and is drained
// 45-52 minutes into every hour (the 05 Dec 2026 21:00Z wave found it at
// remaining=0, reset 14 minutes away). The wave waits for the reset instead of
// failing, within one shared budget that must fit the job timeout
// (orchestrate-crawlers.yml: the wait comes on top of a ~25 minute wave).
export const RATE_LIMIT_MIN_REMAINING = 50;
export const RATE_LIMIT_MAX_WAIT_SECONDS = 1_200;
export const RATE_LIMIT_RESET_MARGIN_MS = 5_000;
const RATE_LIMIT_MAX_WAIT_SECONDS_CEILING = 3_000;

function compareCodePoint(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function positiveRunId(value) {
  const normalized = String(value ?? '');
  return /^[1-9][0-9]*$/.test(normalized) ? normalized : null;
}

function dispatchResponseRunId(body, repository) {
  const runId = positiveRunId(body?.workflow_run_id);
  if (runId === null || typeof body?.run_url !== 'string' || typeof body?.html_url !== 'string') return null;
  try {
    const apiUrl = new URL(body.run_url);
    const htmlUrl = new URL(body.html_url);
    const encodedRepository = repository.split('/').map(encodeURIComponent).join('/');
    if (apiUrl.protocol !== 'https:' || htmlUrl.protocol !== 'https:'
        || apiUrl.hostname !== 'api.github.com' || htmlUrl.hostname !== 'github.com'
        || apiUrl.pathname !== `/repos/${encodedRepository}/actions/runs/${runId}`
        || htmlUrl.pathname !== `/${encodedRepository}/actions/runs/${runId}`) return null;
    return runId;
  } catch {
    return null;
  }
}

class GitHubResponseTooLarge extends Error {
  constructor() {
    super('response_too_large');
  }
}

async function boundedResponseBody(response) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new GitHubResponseTooLarge();
  if (response.body === null) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        throw new GitHubResponseTooLarge();
      }
      // A copy, never a view: over a bare ArrayBuffer `Buffer.from(value)`
      // shares the producer's memory, which a reader may reuse (#7483).
      chunks.push(Buffer.from(value instanceof ArrayBuffer
        ? value.slice(0)
        : value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)));
    }
  } catch (error) {
    await cancelReaderWithDeadline(reader);
    throw error;
  } finally {
    // Releasing the lock is cleanup and must never replace the verdict: older
    // WHATWG streams and polyfilled bodies throw from releaseLock(), which
    // would turn a completed read or `response_too_large` into that error (#9729).
    try { reader.releaseLock(); } catch { /* the read verdict stays authoritative */ }
  }
  const bytes = Buffer.concat(chunks, size);
  if (bytes.length === 0) return null;
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return bytes.toString('utf8');
  }
}

/** A refusal for quota (primary or secondary limit), not for missing permissions. */
function isRateLimitRefusal({ status, body, retryAfter, rateLimitRemaining }) {
  if (status === 429) return true;
  return status === 403 && (rateLimitRemaining === '0' || Boolean(retryAfter)
    || /rate limit/i.test(typeof body?.message === 'string' ? body.message : ''));
}

/**
 * `readFallbackToken` is a second quota for GET only. The dispatch PAT shares its
 * hourly quota with the whole corpus CI: on 28 Nov 2026 (run 46128375214) the
 * POSTs of groups 10-25 created their runs while reads with the same PAT were
 * refused, so no run could be confirmed and a launched wave was rejected with
 * 16 failures. The fallback answer goes through the same validation as the
 * primary one; writes never use it.
 */
export function createGitHubActionsRequester({
  apiUrl,
  token,
  readFallbackToken = null,
  onRateLimitRefusal = (/** @type {Record<string, unknown>} */ _refusal) => {},
  fetchImpl = fetch,
}) {
  if (!/^https?:\/\//.test(apiUrl ?? '') || typeof token !== 'string' || token.length === 0) {
    throw new TypeError('Missing GitHub dispatch API configuration');
  }
  const base = apiUrl.replace(/\/$/, '');
  return async ({
    method,
    path: pathname,
    body,
    apiVersion = GITHUB_API_VERSION,
    timeoutMs = 30_000,
    readFallback = true,
  }) => {
    const controller = new AbortController();
    const boundedTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(30_000, Math.ceil(timeoutMs))
      : 30_000;
    const timer = setTimeout(() => controller.abort(), boundedTimeoutMs);
    const send = async (bearer) => {
      const response = await fetchImpl(`${base}${pathname}`, {
        method,
        redirect: 'error',
        signal: controller.signal,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          'x-github-api-version': apiVersion,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: response.status,
        body: await boundedResponseBody(response),
        retryAfter: response.headers.get('retry-after'),
        rateLimitRemaining: response.headers.get('x-ratelimit-remaining'),
        rateLimitReset: response.headers.get('x-ratelimit-reset'),
      };
    };
    const publicShape = ({
      status, body: responseBody, retryAfter, rateLimitRemaining, rateLimitReset,
    }) => ({
      status, body: responseBody, retryAfter, rateLimitRemaining, rateLimitReset,
    });
    try {
      const primary = await send(token);
      if (!isRateLimitRefusal(primary)) return publicShape(primary);
      let fallback = null;
      if (method === 'GET' && readFallbackToken && readFallback) {
        try {
          fallback = await send(readFallbackToken);
        } catch {
          // The primary refusal stays the verdict.
        }
      }
      onRateLimitRefusal({
        method,
        path: pathname,
        status: primary.status,
        remaining: primary.rateLimitRemaining,
        reset: primary.rateLimitReset,
        fallbackStatus: fallback?.status ?? null,
      });
      return publicShape(fallback?.status === 200 || fallback?.status === 404 ? fallback : primary);
    } finally {
      clearTimeout(timer);
    }
  };
}

async function getAndValidateRun({
  request,
  repository,
  runId,
  identityForRunId,
  sleep,
  attempts = 3,
}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response;
    try {
      response = await request({
        method: 'GET',
        path: `/repos/${repository}/actions/runs/${runId}`,
        apiVersion: GITHUB_API_VERSION,
      });
    } catch {
      response = null;
    }
    if (response?.status === 200) {
      const validation = validateCrawlerGenerationWorkflowRun(
        response.body,
        identityForRunId(runId),
        repository,
      );
      if (validation.valid) return { status: 'matched', observation: validation.observation };
      if (attempt === attempts) return { status: 'binding_mismatch', observation: null };
    }
    if (attempt < attempts) await sleep(attempt * 250);
  }
  return { status: 'unavailable', observation: null };
}

function missingHydrationValue(value) {
  return value === undefined || value === null || value === '';
}

function retryAfterMilliseconds(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) && seconds <= Math.floor(Number.MAX_SAFE_INTEGER / 1_000)
    ? seconds * 1_000
    : null;
}

/**
 * GitHub can return the authoritative workflow_run_id before the exact run
 * snapshot has hydrated its run-name/path/ref fields. Retry only absent or
 * documented transitional values; a contradictory populated value is an
 * immutable binding mismatch and fails immediately.
 */
function isPartialRunHydration(run, binding, errors) {
  if (!Array.isArray(errors) || errors.length === 0) return false;
  return errors.every((error) => {
    switch (error) {
      case 'run_id_mismatch': return missingHydrationValue(run?.id);
      case 'repository_mismatch': return missingHydrationValue(run?.repository?.full_name);
      case 'workflow_name_mismatch': return missingHydrationValue(run?.name);
      case 'run_name_mismatch':
        return missingHydrationValue(run?.display_title) || run?.display_title === binding?.workflowName;
      case 'workflow_path_mismatch': return missingHydrationValue(run?.path);
      case 'event_mismatch': return missingHydrationValue(run?.event);
      case 'head_branch_mismatch': return missingHydrationValue(run?.head_branch);
      case 'head_sha_mismatch': return missingHydrationValue(run?.head_sha);
      case 'run_attempt_invalid': return missingHydrationValue(run?.run_attempt) || run?.run_attempt === 0;
      case 'run_status_invalid': return missingHydrationValue(run?.status);
      case 'run_conclusion_invalid': return missingHydrationValue(run?.conclusion);
      default: return false;
    }
  });
}

async function getAndValidateAuthoritativeRun({
  request,
  repository,
  runId,
  identityForRunId,
  sleep,
  now,
}) {
  const binding = identityForRunId(runId);
  const deadline = now() + DIRECT_RUN_HYDRATION_TIMEOUT_MS;
  for (let attempt = 0; attempt <= DIRECT_RUN_HYDRATION_BACKOFF_MS.length; attempt += 1) {
    const requestBudgetMs = deadline - now();
    if (requestBudgetMs <= 0) break;
    let response;
    try {
      response = await request({
        method: 'GET',
        path: `/repos/${repository}/actions/runs/${runId}`,
        apiVersion: GITHUB_API_VERSION,
        timeoutMs: requestBudgetMs,
      });
    } catch {
      response = null;
    }
    if (response?.status === 403) return { status: 'unavailable', observation: null };
    if (response?.status === 429) {
      const remainingMs = deadline - now();
      const retryAfterMs = retryAfterMilliseconds(response.retryAfter);
      if (attempt === DIRECT_RUN_HYDRATION_BACKOFF_MS.length
          || retryAfterMs === null || retryAfterMs >= remainingMs) {
        return { status: 'unavailable', observation: null };
      }
      await sleep(retryAfterMs);
      continue;
    }
    if (response?.status === 200) {
      const validation = validateCrawlerGenerationWorkflowRun(response.body, binding, repository);
      if (validation.valid) return { status: 'matched', observation: validation.observation };
      if (!isPartialRunHydration(response.body, binding, validation.errors)) {
        return { status: 'binding_mismatch', observation: null };
      }
    }

    const remainingMs = deadline - now();
    if (attempt === DIRECT_RUN_HYDRATION_BACKOFF_MS.length || remainingMs <= 0) break;
    await sleep(Math.min(DIRECT_RUN_HYDRATION_BACKOFF_MS[attempt], remainingMs));
  }
  return { status: 'unavailable', observation: null };
}

async function reconcileExactRun({ request, repository, runName, identityForRunId, sleep }) {
  for (let attempt = 1; attempt <= MAX_RECONCILIATION_ATTEMPTS; attempt += 1) {
    const matches = new Map();
    let listingFailed = false;
    for (let page = 1; page <= MAX_RECONCILIATION_PAGES; page += 1) {
      let response;
      try {
        response = await request({
          method: 'GET',
          path: `/repos/${repository}/actions/runs?event=workflow_dispatch&per_page=100&page=${page}`,
          apiVersion: GITHUB_API_VERSION,
        });
      } catch {
        listingFailed = true;
        break;
      }
      if (response?.status !== 200 || !Array.isArray(response.body?.workflow_runs)
          || response.body.workflow_runs.length > 100) {
        listingFailed = true;
        break;
      }
      for (const run of response.body.workflow_runs) {
        const runId = positiveRunId(run?.id);
        if (runId !== null && run?.display_title === runName) matches.set(runId, run);
      }
      if (response.body.workflow_runs.length < 100) break;
      if (page === MAX_RECONCILIATION_PAGES) return { status: 'duplicate', runId: null };
    }
    if (!listingFailed && matches.size > 1) return { status: 'duplicate', runId: null };
    if (!listingFailed && matches.size === 1) {
      const runId = [...matches.keys()][0];
      const validation = await getAndValidateRun({
        request, repository, runId, identityForRunId, sleep,
      });
      if (validation.status === 'matched') {
        return { status: 'matched', runId, observation: validation.observation };
      }
      if (validation.status === 'binding_mismatch') return { status: 'binding_mismatch', runId: null };
      // The list endpoint can expose a newly-created run before the exact-ID
      // endpoint propagates it. Keep consuming the bounded outer windows; the
      // ambiguous dispatch is never POSTed again.
    }
    if (attempt < MAX_RECONCILIATION_ATTEMPTS) await sleep(RECONCILIATION_DELAY_MS);
  }
  return { status: 'missing', runId: null };
}

/**
 * Dispatch exactly once when reconciliation is available: ambiguous transport
 * failures are observed by exact generation run-name and are never followed
 * by another POST. When reconciliation is unavailable (legacy mode, weaker
 * run-name uniqueness without a generation token), the POST itself is retried
 * a bounded number of times instead — mirroring the old inline bash's
 * dispatch-and-verify-with-poll so a single transient 5xx/timeout does not
 * permanently drop the group (#6935).
 */
export async function dispatchWorkflowOnce({
  repository,
  workflowFile,
  group = null,
  generationToken,
  corpusCodeCommit = null,
  inputs,
  request,
  allowReconciliation = true,
  onRunAdmitted = null,
  groupIds = GROUP_IDS,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  now = () => Date.now(),
  identityForRunId = (runId) => (
    group === null
      ? crawlerGenerationSentinelWorkflowIdentity(generationToken, runId, corpusCodeCommit)
      : crawlerGenerationWorkflowIdentity(group, generationToken, runId, corpusCodeCommit)
  ),
}) {
  if (!isCrawlerGenerationToken(generationToken)) throw new TypeError('Invalid generation token');
  const expectedWorkflowFile = group === null
    ? OBSERVER_WORKFLOW_FILE
    : groupIds.includes(group) && isCrawlerGroupId(group) ? `crawler-group-${group}.yml` : null;
  if (workflowFile === 'translate-pending.yml' || expectedWorkflowFile === null
      || workflowFile !== expectedWorkflowFile) {
    throw new TypeError('Workflow file is outside the crawler generation dispatch domain');
  }
  const runName = identityForRunId('1').runName;
  const postAttempts = allowReconciliation ? 1 : LEGACY_DISPATCH_POST_ATTEMPTS;
  let response;
  let transportFailed = false;
  for (let attempt = 1; attempt <= postAttempts; attempt += 1) {
    transportFailed = false;
    try {
      response = await request({
        method: 'POST',
        path: `/repos/${repository}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`,
        apiVersion: GITHUB_API_VERSION,
        body: {
          ref: corpusCodeCommit === null ? 'main' : crawlerGenerationDispatchRef(generationToken),
          inputs,
        },
      });
    } catch {
      transportFailed = true;
    }
    if (!Number.isInteger(response?.status)) transportFailed = true;
    const retryablePostFailure = transportFailed || response?.status >= 500 || response?.status === 204;
    if (!retryablePostFailure || attempt === postAttempts) break;
    await sleep(attempt * LEGACY_DISPATCH_RETRY_DELAY_MS);
  }

  if (!transportFailed && response.status === 200) {
    const runId = dispatchResponseRunId(response.body, repository);
    if (runId === null) return { status: 'invalid_200_response', runId: null };
    const validation = await getAndValidateAuthoritativeRun({
      request, repository, runId, identityForRunId, sleep, now,
    });
    if (validation.status === 'matched') {
      if (onRunAdmitted && corpusCodeCommit !== null && group !== null) {
        const identity = identityForRunId(runId);
        await onRunAdmitted({
          repository,
          workflow: identity.workflowName,
          workflowFile: identity.workflowFile,
          event: 'workflow_dispatch',
          ref: `refs/heads/${crawlerGenerationDispatchRef(generationToken)}`,
          sha: corpusCodeCommit,
          runId,
          runAttempt: validation.observation.runAttempt,
          group,
          generationToken,
        });
      }
      return { status: 'direct', runId };
    }
    return {
      status: validation.status === 'binding_mismatch' ? 'binding_mismatch' : 'missing',
      runId: null,
    };
  }

  if (transportFailed || response.status >= 500 || response.status === 204) {
    if (!allowReconciliation) {
      return response?.status === 204
        ? { status: 'api_protocol_mismatch', runId: null }
        : { status: 'missing', runId: null };
    }
    let reconciled;
    try {
      reconciled = await reconcileExactRun({
        request, repository, runName, identityForRunId, sleep,
      });
    } catch {
      reconciled = { status: 'missing', runId: null };
    }
    if (response?.status === 204) {
      return reconciled.status === 'matched'
        ? { status: 'reconciled_protocol_mismatch', runId: reconciled.runId }
        : { status: 'api_protocol_mismatch', runId: null };
    }
    if (reconciled.status === 'matched') {
      if (onRunAdmitted && corpusCodeCommit !== null && group !== null) {
        const identity = identityForRunId(reconciled.runId);
        await onRunAdmitted({
          repository,
          workflow: identity.workflowName,
          workflowFile: identity.workflowFile,
          event: 'workflow_dispatch',
          ref: `refs/heads/${crawlerGenerationDispatchRef(generationToken)}`,
          sha: corpusCodeCommit,
          runId: reconciled.runId,
          runAttempt: reconciled.observation.runAttempt,
          group,
          generationToken,
        });
      }
      return { status: 'reconciled_transport_error', runId: reconciled.runId };
    }
    return reconciled;
  }
  return { status: 'rejected', runId: null };
}

function exactPinnedRef(response, dispatchRef, corpusCodeCommit) {
  return response?.status === 200
    && response.body?.ref === `refs/heads/${dispatchRef}`
    && response.body?.object?.type === 'commit'
    && response.body?.object?.sha === corpusCodeCommit;
}

function isExactRefAlreadyExistsConflict(response) {
  return response?.status === 422 && response.body?.message === 'Reference already exists';
}

// A raw transport exception (network blip, DNS hiccup) on the ref-pin read/create is the
// same class of transient failure the reaper's own list call can hit — retry it with the
// existing conflict backoff schedule instead of letting a single blip hard-abort the wave
// as a `crawler_generation_ref_pin_failed`, indistinguishable from a genuine stale-ref
// conflict (#7150 item 1). A real conflict is still a definitive HTTP response, never an
// exception, so this only widens resilience for the transport layer.
async function requestWithTransientRetry({ request, sleep, ...requestArgs }) {
  for (let attempt = 0; attempt <= DISPATCH_REF_CONFLICT_BACKOFF_MS.length; attempt += 1) {
    if (attempt > 0) await sleep(DISPATCH_REF_CONFLICT_BACKOFF_MS[attempt - 1]);
    try {
      return await request(requestArgs);
    } catch {
      // retry on the next iteration; exhausting the schedule falls through to undefined
    }
  }
  return undefined;
}

/**
 * Epoch milliseconds at which a refused request may be retried, from the
 * server's own words: `Retry-After` (seconds, the secondary-limit signal) or
 * `x-ratelimit-reset` (epoch seconds). `null` when the answer names neither.
 */
export function rateLimitRetryAtMs(response, nowMs) {
  const retryAfterMs = retryAfterMilliseconds(response?.retryAfter);
  if (retryAfterMs !== null) return nowMs + retryAfterMs;
  const reset = String(response?.rateLimitReset ?? '');
  return /^[1-9][0-9]{8,12}$/.test(reset) ? Number(reset) * 1_000 : null;
}

export function resolveRateLimitMinRemaining(value) {
  const text = String(value ?? '').trim();
  return /^[0-9]+$/.test(text) ? Number(text) : RATE_LIMIT_MIN_REMAINING;
}

export function resolveRateLimitMaxWaitMs(value) {
  const text = String(value ?? '').trim();
  const seconds = /^[0-9]+$/.test(text) ? Number(text) : RATE_LIMIT_MAX_WAIT_SECONDS;
  return Math.min(seconds, RATE_LIMIT_MAX_WAIT_SECONDS_CEILING) * 1_000;
}

/**
 * One wait budget for the whole wave: the pre-wave check and the pin retry
 * draw from the same pool, so two waits can never add up past the job timeout.
 */
export function createRateLimitWaiter({
  maxWaitMs = RATE_LIMIT_MAX_WAIT_SECONDS * 1_000,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  now = () => Date.now(),
  log = (/** @type {string} */ line) => { process.stderr.write(`${line}\n`); },
} = {}) {
  let budgetMs = maxWaitMs;
  return {
    now,
    log,
    get remainingBudgetMs() { return budgetMs; },
    /** Sleeps until `resetAtMs` plus a margin. `false` (never throws) when it cannot or must not wait. */
    async waitUntilReset({ resetAtMs, label }) {
      if (!Number.isFinite(resetAtMs)) {
        log(`::error::GitHub rate limit on ${label}: no reset time in the answer, not waiting`);
        return false;
      }
      const waitMs = Math.max(0, resetAtMs - now()) + RATE_LIMIT_RESET_MARGIN_MS;
      if (waitMs > budgetMs) {
        log(`::error::GitHub rate limit on ${label}: reset in ${Math.ceil(waitMs / 1_000)}s exceeds the`
          + ` remaining wait budget of ${Math.floor(budgetMs / 1_000)}s; not waiting`
          + ` (CRAWLER_GENERATION_RATE_LIMIT_MAX_WAIT_SECONDS)`);
        return false;
      }
      budgetMs -= waitMs;
      log(`::notice::GitHub rate limit on ${label}: waiting ${Math.ceil(waitMs / 1_000)}s for the reset`
        + ` (at ${new Date(resetAtMs).toISOString()}, ${Math.floor(budgetMs / 1_000)}s of budget left)`);
      await sleep(waitMs);
      return true;
    },
  };
}

/**
 * `GET /rate_limit` is free (it does not consume quota). When the PAT is nearly
 * drained, wait for its reset before the wave touches the corpus: the ref pin
 * and the dispatches are writes and have no second token. An unreadable answer
 * never blocks the wave; a reset too far away fails it explicitly.
 */
export async function waitForRateLimitBudget({
  request,
  waiter,
  minRemaining = RATE_LIMIT_MIN_REMAINING,
}) {
  let response;
  try {
    // The read fallback is off: its answer would describe another token's bucket.
    response = await request({
      method: 'GET', path: '/rate_limit', apiVersion: GITHUB_API_VERSION, readFallback: false,
    });
  } catch {
    response = null;
  }
  const core = response?.status === 200 ? response.body?.resources?.core : null;
  // `Number('')` and `Number(null)` are 0: validate the raw value first, or a
  // malformed answer would read as an empty bucket resetting in 1970.
  const numeric = (value) => (
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
      ? Number(value)
      : Number.NaN
  );
  const remaining = numeric(core?.remaining);
  const reset = numeric(core?.reset);
  if (!Number.isFinite(remaining)) {
    waiter.log('::notice::GitHub rate limit pre-check unreadable; continuing without it');
    return { status: 'unknown', remaining: null };
  }
  if (remaining >= minRemaining) return { status: 'ok', remaining };
  if (!Number.isFinite(reset)) {
    waiter.log(`::warning::GitHub rate limit low (remaining=${remaining}) with no reset time; continuing`);
    return { status: 'unknown', remaining };
  }
  const waited = await waiter.waitUntilReset({
    resetAtMs: reset * 1_000,
    label: `the corpus PAT (remaining=${remaining}<${minRemaining})`,
  });
  if (!waited) throw new Error('crawler_generation_rate_limit_reset_too_far');
  return { status: 'waited', remaining };
}

/** Pin one dedicated branch before the wave so a moving corpus main cannot split the generation. */
export async function ensureCrawlerGenerationDispatchRef({
  request,
  generationToken,
  corpusCodeCommit,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  rateLimitWaiter = null,
}) {
  if (!COMMIT_RE.test(corpusCodeCommit ?? '')) throw new TypeError('Invalid corpus code commit');
  const dispatchRef = crawlerGenerationDispatchRef(generationToken);
  const endpoint = `/repos/${CALLER_REPOSITORY}/git/ref/heads/${dispatchRef}`;
  const readRef = () => requestWithTransientRetry({
    request, sleep, method: 'GET', path: endpoint, apiVersion: GITHUB_API_VERSION,
  });
  let current = await readRef();
  if (exactPinnedRef(current, dispatchRef, corpusCodeCommit)) return dispatchRef;

  if (current?.status === 404) {
    let created;
    // One retry, only when the POST was refused for quota and the server names a
    // reset inside the shared wait budget. The ref is read again first: the
    // refused POST created nothing, but a same-SHA ref that appeared meanwhile is
    // a success, and any other state is terminal.
    for (let pass = 0; ; pass += 1) {
      created = await requestWithTransientRetry({
        request,
        sleep,
        method: 'POST',
        path: `/repos/${CALLER_REPOSITORY}/git/refs`,
        apiVersion: GITHUB_API_VERSION,
        body: { ref: `refs/heads/${dispatchRef}`, sha: corpusCodeCommit },
      });
      if (pass > 0 || !rateLimitWaiter || !isRateLimitRefusal(created ?? {})) break;
      const waited = await rateLimitWaiter.waitUntilReset({
        resetAtMs: rateLimitRetryAtMs(created, rateLimitWaiter.now()),
        label: 'the generation ref pin (POST git/refs)',
      });
      if (!waited) break;
      current = await readRef();
      if (exactPinnedRef(current, dispatchRef, corpusCodeCommit)) return dispatchRef;
      if (current?.status !== 404) throw new Error('crawler_generation_ref_pin_failed');
    }
    const normalizedCreated = created?.status === 201 ? { ...created, status: 200 } : created;
    if (exactPinnedRef(normalizedCreated, dispatchRef, corpusCodeCommit)) return dispatchRef;

    // A concurrent creator can win the race while the exact-ref read replica
    // still returns 404. Hydrate only the same immutable ref after GitHub's
    // documented already-exists conflict; never repeat the POST or discover by
    // listing. A populated mismatch or any other response is terminal.
    if (isExactRefAlreadyExistsConflict(created)) {
      for (let attempt = 0; attempt <= DISPATCH_REF_CONFLICT_BACKOFF_MS.length; attempt += 1) {
        if (attempt > 0) await sleep(DISPATCH_REF_CONFLICT_BACKOFF_MS[attempt - 1]);
        let reread;
        try {
          reread = await request({ method: 'GET', path: endpoint, apiVersion: GITHUB_API_VERSION });
        } catch {
          break;
        }
        if (exactPinnedRef(reread, dispatchRef, corpusCodeCommit)) return dispatchRef;
        if (reread?.status !== 404) break;
      }
    }
  }
  throw new Error('crawler_generation_ref_pin_failed');
}

function exactObservedRef(response, dispatchRef, corpusCodeCommit) {
  return exactPinnedRef(response, dispatchRef, corpusCodeCommit);
}

/**
 * Workflow dispatch resolves and records the run head SHA before returning an accepted run ID.
 * The generation ref is therefore removable only after every group and sentinel dispatch is accepted.
 */
export async function cleanupCrawlerGenerationDispatchRef({ request, generationToken, corpusCodeCommit }) {
  if (!COMMIT_RE.test(corpusCodeCommit ?? '')) throw new TypeError('Invalid corpus code commit');
  const dispatchRef = crawlerGenerationDispatchRef(generationToken);
  const getPath = `/repos/${CALLER_REPOSITORY}/git/ref/heads/${dispatchRef}`;
  const current = await request({ method: 'GET', path: getPath, apiVersion: GITHUB_API_VERSION });
  if (current?.status === 404) return { status: 'already_missing', dispatchRef };
  if (!exactObservedRef(current, dispatchRef, corpusCodeCommit)) {
    throw new Error('crawler_generation_ref_cleanup_binding_mismatch');
  }
  const deleted = await request({
    method: 'DELETE',
    path: `/repos/${CALLER_REPOSITORY}/git/refs/heads/${dispatchRef}`,
    apiVersion: GITHUB_API_VERSION,
  });
  if (deleted?.status !== 204 && deleted?.status !== 404) {
    throw new Error('crawler_generation_ref_cleanup_failed');
  }
  return { status: deleted.status === 404 ? 'already_missing' : 'deleted', dispatchRef };
}

function parseGenerationRef(value) {
  const match = new RegExp(
    `^refs/heads/${CRAWLER_GENERATION_DISPATCH_REF_PREFIX}(.+)$`,
  ).exec(value ?? '');
  const generationToken = match?.[1] ?? null;
  if (!isCrawlerGenerationToken(generationToken)) return null;
  const [runId, runAttempt] = generationToken.split('-');
  return { generationToken, runId, runAttempt: Number(runAttempt) };
}

function exactOrchestratorOwner(run, candidate, now) {
  const pathMatches = run?.path === ORCHESTRATOR_WORKFLOW_PATH
    || (typeof run?.path === 'string' && run.path.startsWith(`${ORCHESTRATOR_WORKFLOW_PATH}@`));
  const updatedAt = Date.parse(run?.updated_at ?? '');
  return String(run?.id ?? '') === candidate.runId
    && run?.repository?.full_name === SITE_REPOSITORY
    && pathMatches
    && run?.run_attempt === candidate.runAttempt
    && run?.status === 'completed'
    && TERMINAL_CONCLUSIONS.has(run?.conclusion)
    && Number.isFinite(updatedAt)
    && now - updatedAt >= CRAWLER_GENERATION_REF_RETENTION_MS;
}

/** Conservatively reap only old, terminal, exactly-owned pins left by cancellation or runner loss. */
export async function reapStaleCrawlerGenerationDispatchRefs({
  request,
  currentGenerationToken,
  now = Date.now(),
}) {
  if (!isCrawlerGenerationToken(currentGenerationToken) || !Number.isFinite(now)) {
    throw new TypeError('Invalid crawler generation reaper input');
  }
  let response;
  try {
    response = await request({
      method: 'GET',
      path: `/repos/${CALLER_REPOSITORY}/git/matching-refs/heads/${CRAWLER_GENERATION_DISPATCH_REF_PREFIX}`,
      apiVersion: GITHUB_API_VERSION,
    });
  } catch {
    return { status: 'list_failed', listed: 0, reaped: 0, preserved: 0, truncated: false };
  }
  if (response?.status !== 200 || !Array.isArray(response.body)) {
    return { status: 'list_failed', listed: 0, reaped: 0, preserved: 0, truncated: false };
  }
  const listed = response.body;
  const seenRefs = new Set();
  let preserved = 0;
  const candidates = [];
  for (const observed of listed) {
    const candidate = parseGenerationRef(observed?.ref);
    if (!candidate || candidate.generationToken === currentGenerationToken
        || observed?.object?.type !== 'commit' || !COMMIT_RE.test(observed?.object?.sha ?? '')
        || seenRefs.has(observed.ref)) {
      preserved += 1;
      continue;
    }
    seenRefs.add(observed.ref);
    candidates.push({ observed, ...candidate });
  }
  candidates.sort((left, right) => {
    const leftRunId = BigInt(left.runId);
    const rightRunId = BigInt(right.runId);
    if (leftRunId !== rightRunId) return leftRunId < rightRunId ? -1 : 1;
    return left.runAttempt - right.runAttempt;
  });
  const truncated = candidates.length > MAX_CRAWLER_GENERATION_REAPER_CANDIDATES;
  preserved += Math.max(0, candidates.length - MAX_CRAWLER_GENERATION_REAPER_CANDIDATES);
  let reaped = 0;
  for (const candidate of candidates.slice(0, MAX_CRAWLER_GENERATION_REAPER_CANDIDATES)) {
    const { observed } = candidate;
    let owner;
    try {
      owner = await request({
        method: 'GET',
        path: `/repos/${SITE_REPOSITORY}/actions/runs/${candidate.runId}`,
        apiVersion: GITHUB_API_VERSION,
      });
    } catch {
      preserved += 1;
      continue;
    }
    if (owner?.status !== 200 || !exactOrchestratorOwner(owner.body, candidate, now)) {
      preserved += 1;
      continue;
    }
    const dispatchRef = crawlerGenerationDispatchRef(candidate.generationToken);
    const getPath = `/repos/${CALLER_REPOSITORY}/git/ref/heads/${dispatchRef}`;
    let current;
    try {
      current = await request({ method: 'GET', path: getPath, apiVersion: GITHUB_API_VERSION });
    } catch {
      preserved += 1;
      continue;
    }
    if (current?.status === 404) {
      reaped += 1;
      continue;
    }
    if (!exactObservedRef(current, dispatchRef, observed.object.sha)) {
      preserved += 1;
      continue;
    }
    let deleted;
    try {
      deleted = await request({
        method: 'DELETE',
        path: `/repos/${CALLER_REPOSITORY}/git/refs/heads/${dispatchRef}`,
        apiVersion: GITHUB_API_VERSION,
      });
    } catch {
      preserved += 1;
      continue;
    }
    if (deleted?.status === 204 || deleted?.status === 404) reaped += 1;
    else preserved += 1;
  }
  return { status: 'ok', listed: listed.length, reaped, preserved, truncated };
}

function buildCheckpoint({
  generationToken,
  siteCodeCommit,
  corpusCodeCommit,
  groupRunIds,
  dispatchDiagnostics,
  groupIds,
}) {
  return createCrawlerGenerationSentinel({
    generationToken, siteCodeCommit, corpusCodeCommit, groupRunIds, dispatchDiagnostics, groupIds,
  });
}

export async function runCrawlerGenerationDispatchWave({
  generationToken,
  siteCodeCommit,
  corpusCodeCommit = null,
  shadowReady,
  checkpointPath,
  delayMs,
  dispatch,
  groupIds = GROUP_IDS,
  onCheckpoint = (/** @type {ReturnType<typeof buildCheckpoint>} */ _checkpoint) => {},
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
}) {
  if (shadowReady !== true
      || !isCrawlerGenerationToken(generationToken)
      || !COMMIT_RE.test(siteCodeCommit ?? '')
      || !COMMIT_RE.test(corpusCodeCommit ?? '')) {
    throw new TypeError('Invalid crawler generation wave identity');
  }
  const groupRunIds = Object.fromEntries(groupIds.map((group) => [group, null]));
  const dispatchDiagnostics = Object.fromEntries(groupIds.map((group) => [
    group, { status: 'missing', runId: null },
  ]));
  const persist = () => {
    const checkpoint = buildCheckpoint({
      generationToken,
      siteCodeCommit,
      corpusCodeCommit,
      groupRunIds,
      dispatchDiagnostics,
      groupIds,
    });
    writeJsonAtomic(checkpointPath, checkpoint, { compact: true });
    onCheckpoint(checkpoint);
    return checkpoint;
  };
  let checkpoint = persist();
  for (const [index, group] of groupIds.entries()) {
    let outcome;
    try {
      outcome = await dispatch({
        group,
        workflowFile: `crawler-group-${group}.yml`,
        runName: crawlerGenerationRunName(group, generationToken),
        inputs: {
          skip_ai_translation: '1',
          generation_token: generationToken,
          site_code_commit: siteCodeCommit,
        },
      });
    } catch {
      outcome = { status: 'rejected', runId: null };
    }
    if (!DISPATCH_STATUS_SET.has(outcome?.status)
        || (ACCEPTED_STATUSES.has(outcome.status) && positiveRunId(outcome.runId) === null)) {
      outcome = { status: 'rejected', runId: null };
    }
    const accepted = ACCEPTED_STATUSES.has(outcome.status);
    groupRunIds[group] = accepted ? outcome.runId : null;
    dispatchDiagnostics[group] = {
      status: outcome.status,
      runId: outcome.runId,
    };
    checkpoint = persist();
    if (index < groupIds.length - 1 && delayMs > 0) await sleep(delayMs);
  }
  return checkpoint;
}

function crawlerGenerationContractReasons(contract, observerBytes, remoteArtifacts, groupIds = GROUP_IDS) {
  const reasons = [];
  const observers = Array.isArray(contract?.observers) ? contract.observers : [];
  const observer = observers.find((entry) => entry?.target === OBSERVER_TARGET);
  const expectedArtifacts = [
    ...groupIds.map((group) => `crawler-group-${group}.yml`),
    'translate-pending.yml',
  ].sort(compareCodePoint);
  let contractShapeValid = false;
  try {
    const actualArtifacts = Array.isArray(contract?.artifacts)
      ? contract.artifacts.map((entry) => entry?.file).sort(compareCodePoint)
      : [];
    const cardinality = validateCrawlerRosterCardinalityDeclaration({
      declared: contract?.crawlerRosterCardinality,
      sourceCommit: contract?.sourceCommit,
      groupCount: groupIds.length,
      artifactCount: expectedArtifacts.length,
      crawlerCount: contract?.crawlerCount,
    });
    contractShapeValid = contract?.schemaVersion === 1
      && contract?.groupCount === groupIds.length
      && contract?.artifactCount === expectedArtifacts.length
      && canonicalJson(actualArtifacts) === canonicalJson(expectedArtifacts)
      && cardinality.valid
      && contract?.observerCount === observers.length
      && contract?.crawlerGeneration?.mode === 'shadow'
      && contract?.crawlerGeneration?.rosterPath === CRAWLER_ROSTER_PATH
      && contract?.crawlerGeneration?.dispatchesTranslation === false
      && Boolean(observer)
      && observer.source === 'observers/workflows/crawler-generation-observer-shadow.yml';
  } catch {
    // A malformed JSON contract can still contain values canonicalJson cannot
    // represent (most commonly a missing artifact `file` becomes undefined).
    // Keep the preflight diagnostic path alive so the caller writes its
    // blocking output and performs its normal cleanup.
  }
  if (!contractShapeValid) {
    reasons.push('contract_invalid');
  }
  if (!Buffer.isBuffer(observerBytes) || observer?.sha256 !== sha256(observerBytes)) {
    reasons.push('observer_hash_mismatch');
  }
  if (remoteArtifacts === null) return reasons;
  const groupArtifacts = new Map(
    Array.isArray(contract?.artifacts)
      ? contract.artifacts.map((entry) => [entry?.file, entry])
      : [],
  );
  for (const group of groupIds) {
    const file = `crawler-group-${group}.yml`;
    const contractArtifact = groupArtifacts.get(file);
    const bytes = remoteArtifacts?.[file];
    if (!Buffer.isBuffer(bytes)
        || !SHA256_RE.test(contractArtifact?.artifactSha256 ?? '')
        || sha256(bytes) !== contractArtifact.artifactSha256) {
      reasons.push('group_artifact_hash_mismatch');
      break;
    }
  }
  return reasons;
}

function crawlerArtifactLineageMatches(localContract, remoteArtifacts, groupIds) {
  const localArtifacts = new Map(
    Array.isArray(localContract?.artifacts)
      ? localContract.artifacts.map((entry) => [entry?.file, entry])
      : [],
  );
  return Array.isArray(groupIds) && groupIds.every((group) => {
    const file = `crawler-group-${group}.yml`;
    const bytes = remoteArtifacts?.[file];
    const artifact = localArtifacts.get(file);
    return Buffer.isBuffer(bytes)
      && SHA256_RE.test(artifact?.artifactSha256 ?? '')
      && sha256(bytes) === artifact.artifactSha256;
  });
}

// Il mirror di `.github/corpus-workflows/**` e il tree del repo corpus sono
// allineati da un lockstep ASINCRONO (site → corpus, ~6 min: il merge site
// 4b614a72 delle 12:41:01 è arrivato sul corpus alle 12:46:45). Una wave che
// parte dentro quella finestra vede un mirror LEGITTIMAMENTE più avanti del
// remoto: prima di #6876 questo dava `contract_mismatch` +
// `group_artifact_hash_mismatch`, exit 1, job rosso e — peggio — lo skip dello
// step che dispaccia i gruppi, cioè zero crawler per quel ciclo, per una
// condizione che si auto-risolve alla run successiva.
//
// Il contratto che GOVERNA il dispatch è quello pubblicato sul commit corpus
// che stiamo per pinnare: è quel tree che eseguirà, quindi è contro di lui che
// vanno verificati gli hash di ogni artifact di gruppo e dell'observer (binding integrity,
// #6806/#6933 — invariata, anzi ora verificata sull'oggetto giusto). Il mirror
// locale resta l'ancora di LINEAGE: uno skew con lo stesso
// `sourceRepository` e `generatorSha256` è compatibile; uno skew di generatore
// viene prima riconciliato dal chiamante entro una finestra bounded. Se il
// il contratto remoto è rintracciabile byte per byte nella storia del sito,
// la wave può usare quel commit storico compatibile con un warning, senza
// eseguire codice del sito che il corpus non ha ancora ricevuto. Qualsiasi
// altro motivo di divergenza resta fail-closed come prima.
export function evaluateCrawlerGenerationPreflight({
  corpusCodeCommit,
  localContract,
  remoteContract,
  localObserver,
  remoteObserver,
  remoteWorkflow,
  remoteArtifacts,
  verifiedSiteCodeCommit = null,
  siteCodeFallback = null,
}) {
  const reasons = [];
  if (!COMMIT_RE.test(corpusCodeCommit ?? '')) reasons.push('corpus_commit_invalid');
  const discover = (contract) => {
    try { return deriveCrawlerGroupIdsFromContract(contract); } catch { return null; }
  };
  const localGroupIds = discover(localContract);
  const remoteGroupIds = discover(remoteContract);
  if (localGroupIds === null || remoteGroupIds === null) reasons.push('contract_invalid');
  if (localGroupIds !== null && remoteGroupIds !== null
      && canonicalJson(localGroupIds) !== canonicalJson(remoteGroupIds)) {
    reasons.push('group_set_mismatch');
  }
  let mirrorSkew = true;
  try {
    mirrorSkew = canonicalJson(localContract) !== canonicalJson(remoteContract)
      || !Buffer.isBuffer(localObserver) || !Buffer.isBuffer(remoteObserver)
      || sha256(localObserver) !== sha256(remoteObserver);
  } catch {
    reasons.push('contract_invalid');
  }
  reasons.push(...crawlerGenerationContractReasons(
    remoteContract,
    remoteObserver,
    remoteArtifacts,
    remoteGroupIds ?? [],
  ));
  if (remoteWorkflow?.state !== 'active' || remoteWorkflow?.path !== OBSERVER_TARGET) {
    reasons.push('observer_workflow_inactive');
  }
  if (mirrorSkew) {
    reasons.push(...crawlerGenerationContractReasons(localContract, localObserver, null, localGroupIds ?? []));
    const sameLineage = localContract?.sourceRepository === SITE_REPOSITORY
      && remoteContract?.sourceRepository === SITE_REPOSITORY
      && SHA256_RE.test(remoteContract?.generatorSha256 ?? '')
      && remoteContract.generatorSha256 === localContract?.generatorSha256;
    if (!sameLineage) {
      reasons.push('contract_mismatch');
      const sameGroupSet = localGroupIds !== null && remoteGroupIds !== null
        && canonicalJson(localGroupIds) === canonicalJson(remoteGroupIds);
      if (sameGroupSet && !crawlerArtifactLineageMatches(localContract, remoteArtifacts, remoteGroupIds)) {
        // A different generator plus different pinned workflow bytes is a real
        // lineage change, not a mirror read that can converge on the next
        // attempt. Keep the gate closed and avoid spending the retry window.
        reasons.push('crawler_artifact_lineage_mismatch');
      }
    }
  }
  if (canUseSiteContractFallback({
    reasons,
    localContract,
    remoteContract,
    siteCodeCommit: verifiedSiteCodeCommit,
  })) {
    return {
      ready: true,
      dispatchMode: 'shadow',
      corpusCodeCommit,
      siteCodeCommit: verifiedSiteCodeCommit,
      reasons: [],
      warnings: ['site_contract_compatibility_fallback'],
      ...(siteCodeFallback ? { siteCodeFallback } : {}),
    };
  }
  const ready = reasons.length === 0;
  return {
    ready,
    dispatchMode: ready ? 'shadow' : 'blocked',
    corpusCodeCommit: ready ? corpusCodeCommit : null,
    reasons: [...new Set(reasons)].sort(compareCodePoint),
    warnings: ready && mirrorSkew ? ['corpus_mirror_lockstep_pending'] : [],
  };
}

function decodeContentsResponse(response) {
  if (response.status !== 200 || response.body?.encoding !== 'base64'
      || typeof response.body?.content !== 'string') throw new Error('contents_response_invalid');
  return Buffer.from(response.body.content.replace(/\s/g, ''), 'base64');
}

function preflightRetryDelay(response, attempt) {
  const retryAfterSeconds = Number(response?.retryAfter);
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
    return Math.min(MAX_PREFLIGHT_READ_DELAY_MS, Math.ceil(retryAfterSeconds * 1_000));
  }
  return Math.min(MAX_PREFLIGHT_READ_DELAY_MS, attempt * PREFLIGHT_READ_DELAY_MS);
}

function isRetryablePreflightResponse(response) {
  return response?.status === 429
    || response?.status >= 500
    || (response?.status === 403 && typeof response.retryAfter === 'string' && response.retryAfter.length > 0);
}

async function requestPreflightRead({ request, input, sleep }) {
  let transportError;
  for (let attempt = 1; attempt <= PREFLIGHT_READ_ATTEMPTS; attempt += 1) {
    try {
      const response = await request(input);
      if (!isRetryablePreflightResponse(response) || attempt === PREFLIGHT_READ_ATTEMPTS) return response;
      await sleep(preflightRetryDelay(response, attempt));
    } catch (error) {
      transportError = error;
      if (attempt === PREFLIGHT_READ_ATTEMPTS) throw transportError;
      await sleep(preflightRetryDelay(null, attempt));
    }
  }
  throw transportError;
}

class PreflightInfrastructureFailure extends Error {
  constructor(stage, code, status = null) {
    super(code);
    this.diagnostic = {
      stage,
      code,
      ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
    };
  }
}

async function requiredPreflightRead(stage, invalidResponseCode, options) {
  let response;
  try {
    response = await requestPreflightRead(options);
  } catch (error) {
    throw new PreflightInfrastructureFailure(stage,
      error instanceof GitHubResponseTooLarge ? 'response_too_large' : 'request_failed');
  }
  if (response?.status !== 200) {
    throw new PreflightInfrastructureFailure(stage, invalidResponseCode, response?.status);
  }
  return response;
}

async function requiredPreflightContents(stage, options) {
  const response = await requiredPreflightRead(stage, 'contents_response_invalid', options);
  try {
    return decodeContentsResponse(response);
  } catch {
    throw new PreflightInfrastructureFailure(stage, 'contents_response_invalid');
  }
}

function readPreflightFile(stage, file) {
  try {
    return fs.readFileSync(file);
  } catch {
    throw new PreflightInfrastructureFailure(stage, 'file_unreadable');
  }
}

function parsePreflightJson(stage, bytes) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new PreflightInfrastructureFailure(stage, 'invalid_json');
  }
}

export async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }));
  return results;
}

function isPotentialTransientLineageMismatch(result, localContract, remoteContract) {
  const reasons = new Set(Array.isArray(result?.reasons) ? result.reasons : []);
  // A generator change can legitimately make every generated workflow byte
  // change before the site->corpus lockstep catches up. The artifact-lineage
  // reason is retryable only in this exact shape: evaluate... has already
  // verified the pinned remote contract, observer, workflow set and artifact
  // hashes, and there are no other blocking reasons to hide.
  return result?.ready === false
    && hasRecoverableContractMismatch([...reasons])
    && localContract?.sourceRepository === SITE_REPOSITORY
    && remoteContract?.sourceRepository === SITE_REPOSITORY
    && SHA256_RE.test(localContract?.generatorSha256 ?? '')
    && SHA256_RE.test(remoteContract?.generatorSha256 ?? '')
    && localContract.generatorSha256 !== remoteContract.generatorSha256;
}

function hasRecoverableContractMismatch(reasons) {
  const unique = new Set(Array.isArray(reasons) ? reasons : []);
  return (unique.size === 1 && unique.has('contract_mismatch'))
    || (unique.size === 2
      && unique.has('contract_mismatch')
      && unique.has('crawler_artifact_lineage_mismatch'));
}

function canUseSiteContractFallback({ reasons, localContract, remoteContract, siteCodeCommit }) {
  return COMMIT_RE.test(siteCodeCommit ?? '')
    && hasRecoverableContractMismatch(reasons)
    && localContract?.sourceRepository === SITE_REPOSITORY
    && remoteContract?.sourceRepository === SITE_REPOSITORY
    && SHA256_RE.test(localContract?.generatorSha256 ?? '')
    && SHA256_RE.test(remoteContract?.generatorSha256 ?? '')
    && localContract.generatorSha256 !== remoteContract.generatorSha256;
}

async function readSiteContractAt({ request, sleep, ref }) {
  let response;
  try {
    response = await requestPreflightRead({
      request,
      sleep,
      input: {
        method: 'GET',
        path: `/repos/${SITE_REPOSITORY}/contents/${SITE_CONTRACT_PATH}?ref=${encodeURIComponent(ref)}`,
        apiVersion: GITHUB_API_VERSION,
      },
    });
  } catch {
    return null;
  }
  if (response?.status !== 200) return null;
  try {
    return JSON.parse(decodeContentsResponse(response).toString('utf8'));
  } catch {
    return null;
  }
}

// La cronologia `commits?path=contract.json` elenca SOLO i commit che hanno
// cambiato il contratto: il primo che coincide col corpus è quello che lo ha
// INTRODOTTO, cioè il commit più vecchio possibile con quel contratto. Le
// ondate lanciate su quel commit perdono tutte le fix mergiate fra
// l'introduzione e il cambio di contratto successivo (run corpus 37112857893:
// checkout a 4b0f33de, 21 ore prima del contratto successivo). L'ultimo commit
// di `main` che ha ancora il contratto compatibile è il genitore del commit
// che lo ha sostituito: lo si usa solo dopo aver riletto il contratto a quel
// ref, così una storia non lineare ricade sul commit introduttivo invece di
// eseguire codice che presuppone workflow diversi.
// LIMITE noto: `parents[0]` è l'ultimo commit di `main` con quel contratto
// solo se il commit che lo ha sostituito sta sulla first-parent di `main`
// (squash merge, la regola del repo). Se il cambio arrivasse con un merge
// commit non squash, la cronologia elencherebbe il commit del BRANCH e il suo
// genitore sarebbe uno stato intermedio della PR con lo stesso contratto:
// supera la rilettura e viene scelto con `stale: false`. Il contratto resta
// compatibile, quindi l'ondata è corretta ma può essere più arretrata del
// necessario; la misura affidabile del ritardo è `commitsBehindMain`.
async function resolveLatestCompatibleSiteCodeCommit({ request, sleep, remoteContract, supersedingEntry }) {
  const parentCommit = supersedingEntry?.parents?.[0]?.sha;
  if (!COMMIT_RE.test(parentCommit ?? '')) return { reason: 'superseding_parent_unavailable' };
  const parentContract = await readSiteContractAt({ request, sleep, ref: parentCommit });
  if (parentContract === null) return { reason: 'superseding_parent_contract_unreadable' };
  try {
    if (canonicalJson(parentContract) !== canonicalJson(remoteContract)) {
      return { reason: 'superseding_parent_contract_mismatch' };
    }
  } catch {
    return { reason: 'superseding_parent_contract_mismatch' };
  }
  return { siteCodeCommit: parentCommit, reason: 'parent_of_superseding_contract_change' };
}

async function resolveCompatibleSiteCodeCommit({ request, remoteContract, sleep }) {
  let historyResponse;
  try {
    historyResponse = await requestPreflightRead({
      request,
      sleep,
      input: {
        method: 'GET',
        path: `/repos/${SITE_REPOSITORY}/commits?path=${encodeURIComponent(SITE_CONTRACT_PATH)}&sha=main&per_page=${MAX_SITE_CONTRACT_HISTORY_CANDIDATES}`,
        apiVersion: GITHUB_API_VERSION,
      },
    });
  } catch {
    return null;
  }
  if (historyResponse?.status !== 200 || !Array.isArray(historyResponse.body)) return null;
  const history = historyResponse.body.slice(0, MAX_SITE_CONTRACT_HISTORY_CANDIDATES);
  for (const [index, entry] of history.entries()) {
    const introducingCommit = entry?.sha;
    if (!COMMIT_RE.test(introducingCommit ?? '')) continue;
    const siteContract = await readSiteContractAt({ request, sleep, ref: introducingCommit });
    if (siteContract === null) continue;
    try {
      if (canonicalJson(siteContract) !== canonicalJson(remoteContract)) continue;
    } catch {
      return null;
    }
    if (index === 0) {
      return {
        siteCodeCommit: introducingCommit,
        strategy: 'contract_introducing_commit',
        reason: 'latest_contract_change_on_main',
        contractIntroducedBy: introducingCommit,
        supersededBy: null,
        stale: false,
      };
    }
    const supersedingEntry = history[index - 1];
    const supersededBy = COMMIT_RE.test(supersedingEntry?.sha ?? '') ? supersedingEntry.sha : null;
    const latest = await resolveLatestCompatibleSiteCodeCommit({
      request, sleep, remoteContract, supersedingEntry,
    });
    if (latest.siteCodeCommit) {
      return {
        siteCodeCommit: latest.siteCodeCommit,
        strategy: 'latest_compatible_main_commit',
        reason: latest.reason,
        contractIntroducedBy: introducingCommit,
        supersededBy,
        stale: false,
      };
    }
    // Il commit introduttivo resta un'ondata valida (#10474: meglio codice
    // vecchio che nessuna ondata), ma è più arretrato del genitore atteso:
    // `stale` è il segnale che l'orchestratore trasforma in issue.
    return {
      siteCodeCommit: introducingCommit,
      strategy: 'contract_introducing_commit',
      reason: latest.reason,
      contractIntroducedBy: introducingCommit,
      supersededBy,
      stale: true,
    };
  }
  return null;
}

// Quanto è arretrato il commit scelto rispetto a `main` del sito. Solo
// diagnostica: una lettura fallita lascia `null`, mai un numero inventato, e
// non cambia la decisione di dispatch.
async function measureSiteCodeLag({ request, sleep, siteCodeCommit, siteMainCommit }) {
  const head = COMMIT_RE.test(siteMainCommit ?? '') ? siteMainCommit : 'main';
  try {
    const response = await requestPreflightRead({
      request,
      sleep,
      input: {
        method: 'GET',
        path: `/repos/${SITE_REPOSITORY}/compare/${encodeURIComponent(siteCodeCommit)}...${encodeURIComponent(head)}?per_page=1`,
        apiVersion: GITHUB_API_VERSION,
      },
    });
    const aheadBy = response?.status === 200 ? response.body?.ahead_by : null;
    return Number.isSafeInteger(aheadBy) && aheadBy >= 0 ? aheadBy : null;
  } catch {
    return null;
  }
}

async function readPreflightSnapshot({ request, localContract, localObserver, sleep }) {
  // Read the ref directly. The commit endpoint can include a large file diff.
  const refResponse = await requiredPreflightRead('corpus_ref', 'corpus_commit_response_invalid', {
    request,
    sleep,
    input: { method: 'GET', path: `/repos/${CALLER_REPOSITORY}/git/ref/heads/main`, apiVersion: GITHUB_API_VERSION },
  });
  const object = refResponse?.body?.object;
  const corpusCodeCommit = refResponse.body?.ref === 'refs/heads/main'
    && object?.type === 'commit'
    && COMMIT_RE.test(object.sha ?? '')
    ? object.sha
    : null;
  if (corpusCodeCommit === null) {
    throw new PreflightInfrastructureFailure('corpus_ref', 'corpus_commit_response_invalid');
  }
  const contentRef = encodeURIComponent(corpusCodeCommit);
  const remoteContractBytes = await requiredPreflightContents('corpus_contract', {
    request, sleep,
    input: { method: 'GET', path: `/repos/${CALLER_REPOSITORY}/contents/generator/data/crawler-cross-repo-contract.json?ref=${contentRef}`, apiVersion: GITHUB_API_VERSION },
  });
  const remoteContract = parsePreflightJson('corpus_contract', remoteContractBytes);
  const remoteObserver = await requiredPreflightContents('corpus_observer', {
    request, sleep,
    input: { method: 'GET', path: `/repos/${CALLER_REPOSITORY}/contents/${OBSERVER_TARGET}?ref=${contentRef}`, apiVersion: GITHUB_API_VERSION },
  });
  let remoteGroupIds = null;
  try { remoteGroupIds = deriveCrawlerGroupIdsFromContract(remoteContract); } catch { /* preflight reports contract_invalid */ }
  const remoteArtifacts = remoteGroupIds === null ? null : Object.fromEntries(await mapWithConcurrency(remoteGroupIds, PREFLIGHT_READ_CONCURRENCY, async (group) => {
    const file = `crawler-group-${group}.yml`;
    return [file, await requiredPreflightContents('corpus_group_workflow', {
      request, sleep,
      input: { method: 'GET', path: `/repos/${CALLER_REPOSITORY}/contents/.github/workflows/${file}?ref=${contentRef}`, apiVersion: GITHUB_API_VERSION },
    })];
  }));
  const workflow = await requiredPreflightRead('corpus_observer_workflow', 'workflow_response_invalid', {
    request, sleep,
    input: { method: 'GET', path: `/repos/${CALLER_REPOSITORY}/actions/workflows/${OBSERVER_WORKFLOW_FILE}`, apiVersion: GITHUB_API_VERSION },
  });
  return {
    result: evaluateCrawlerGenerationPreflight({
      corpusCodeCommit,
      localContract,
      remoteContract,
      localObserver,
      remoteObserver,
      remoteArtifacts,
      remoteWorkflow: workflow.body,
    }),
    remoteContract,
    corpusCodeCommit,
    remoteObserver,
    remoteArtifacts,
    remoteWorkflow: workflow.body,
  };
}

export async function runPreflight({
  request,
  contractPath,
  observerPath,
  sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
  onTransientMismatch = () => {},
  siteMainCommit = null,
}) {
  const localContract = parsePreflightJson('local_contract', readPreflightFile('local_contract', contractPath));
  const localObserver = readPreflightFile('local_observer', observerPath);
  const maxAttempts = PREFLIGHT_ALIGNMENT_BACKOFF_MS.length + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const snapshot = await readPreflightSnapshot({ request, localContract, localObserver, sleep });
    let { result } = snapshot;
    if (!result.ready && hasRecoverableContractMismatch(result.reasons)) {
      const compatible = await resolveCompatibleSiteCodeCommit({
        request,
        remoteContract: snapshot.remoteContract,
        sleep,
      });
      const siteCodeCommit = compatible?.siteCodeCommit ?? null;
      if (canUseSiteContractFallback({
        reasons: result.reasons,
        localContract,
        remoteContract: snapshot.remoteContract,
        siteCodeCommit,
      })) {
        result = evaluateCrawlerGenerationPreflight({
          siteCodeFallback: {
            strategy: compatible.strategy,
            reason: compatible.reason,
            contractIntroducedBy: compatible.contractIntroducedBy,
            supersededBy: compatible.supersededBy,
            stale: compatible.stale,
            siteMainCommit: COMMIT_RE.test(siteMainCommit ?? '') ? siteMainCommit : null,
            commitsBehindMain: await measureSiteCodeLag({ request, sleep, siteCodeCommit, siteMainCommit }),
          },
          corpusCodeCommit: snapshot.corpusCodeCommit,
          localContract,
          remoteContract: snapshot.remoteContract,
          localObserver,
          remoteObserver: snapshot.remoteObserver,
          remoteArtifacts: snapshot.remoteArtifacts,
          remoteWorkflow: snapshot.remoteWorkflow,
          verifiedSiteCodeCommit: siteCodeCommit,
        });
      }
    }
    const retryable = isPotentialTransientLineageMismatch(result, localContract, snapshot.remoteContract);
    if (!retryable || attempt === maxAttempts) {
      if (attempt === 1) return result;
      return {
        ...result,
        reconciliation: {
          status: result.ready ? 'aligned_after_retry' : retryable ? 'exhausted' : 'blocked',
          attempts: attempt,
          maxAttempts,
        },
      };
    }
    const delayMs = PREFLIGHT_ALIGNMENT_BACKOFF_MS[attempt - 1];
    onTransientMismatch({
      attempt,
      nextAttempt: attempt + 1,
      maxAttempts,
      delayMs,
      reasons: result.reasons,
    });
    await sleep(delayMs);
  }
  throw new Error('crawler_generation_preflight_reconciliation_unreachable');
}

// Output dello step di preflight letti da orchestrate-crawlers.yml. Le chiavi
// `site_code_fallback_*` alimentano lo step che apre o chiude la issue
// «Ondata crawler su codice arretrato»: `stale` è vero solo per un'ondata
// PRONTA lanciata sul commit introduttivo mentre esiste un contratto successivo.
export function formatPreflightStepOutputs(result) {
  const reasonText = result.reasons?.length > 0 ? result.reasons.join(',') : 'none';
  const fallback = result.siteCodeFallback ?? null;
  return `ready=${result.ready}\ndispatch_mode=${result.dispatchMode}\ncorpus_commit=${result.corpusCodeCommit ?? ''}`
    + `\nsite_code_commit=${result.siteCodeCommit ?? ''}\nreasons=${reasonText}`
    + `\nsite_code_fallback_stale=${result.ready === true && fallback?.stale === true}`
    + `\nsite_code_fallback_reason=${fallback?.reason ?? ''}`
    + `\nsite_code_fallback_superseded_by=${fallback?.supersededBy ?? ''}`
    + `\nsite_code_commits_behind_main=${fallback?.commitsBehindMain ?? ''}\n`;
}

function parseArguments(argv) {
  const mode = argv[0];
  if (!['preflight', 'dispatch-groups', 'dispatch-sentinel', 'cleanup-ref'].includes(mode)) {
    throw new TypeError('Invalid crawler generation dispatch mode');
  }
  const values = {};
  for (let index = 1; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!/^--[a-z-]+$/.test(flag ?? '') || typeof value !== 'string' || value.length === 0 || flag in values) {
      throw new TypeError('Invalid crawler generation dispatch arguments');
    }
    values[flag] = value;
  }
  const requiredByMode = {
    preflight: ['--contract', '--observer'],
    'dispatch-groups': [
      '--generation-token', '--site-code-commit', '--corpus-code-commit', '--shadow-ready', '--delay-seconds',
      '--failure-tolerance', '--dry-run', '--contract', '--repository', '--runner-temp', '--checkpoint',
    ],
    'dispatch-sentinel': ['--generation-token', '--contract', '--repository', '--runner-temp', '--checkpoint'],
    'cleanup-ref': ['--generation-token', '--corpus-code-commit'],
  };
  const required = requiredByMode[mode];
  if (Object.keys(values).some((flag) => !required.includes(flag))
      || required.some((flag) => !(flag in values))) {
    throw new TypeError('Crawler generation dispatch arguments do not match the selected mode');
  }
  return { mode, values };
}

function safeCheckpoint(values) {
  const repository = path.resolve(values['--repository']);
  const runnerTemp = fs.realpathSync(values['--runner-temp']);
  return assertSafeRunnerReportOutput(
    repository,
    runnerTemp,
    path.resolve(values['--checkpoint']),
    'crawler-generation-dispatch',
  );
}

async function dispatchRequesterOptions(env, readPat) {
  return {
    apiUrl: env.GITHUB_API_URL,
    token: await readPat(env),
    readFallbackToken: env.CRAWLER_GENERATION_READ_FALLBACK_TOKEN || null,
    onRateLimitRefusal: ({ method, path: pathname, status, remaining, reset, fallbackStatus }) => {
      const quotaHeader = (value) => typeof value === 'string' && /^[0-9]{1,16}$/.test(value)
        ? value
        : 'unknown';
      process.stderr.write(
        `::warning::GitHub rate limit refused ${method} ${pathname} (status=${status},`
        + ` remaining=${quotaHeader(remaining)}, reset=${quotaHeader(reset)},`
        + ` read_fallback_status=${fallbackStatus ?? 'not_used'})\n`,
      );
    },
  };
}

// Stage reported by resolveCorpusGitHubPat while CONSOLATO_SYNC_PAUSED is on.
const CORPUS_PAUSED_STAGE = 'corpus_paused';

async function createPreflightRequester(env, readPat) {
  let options;
  try {
    options = await dispatchRequesterOptions(env, readPat);
  } catch (error) {
    const credentialFailure = corpusGitHubPatFailure(error);
    throw new PreflightInfrastructureFailure(
      credentialFailure?.stage ?? 'corpus_credentials', 'credentials_unavailable', credentialFailure?.status,
    );
  }
  try {
    return createGitHubActionsRequester(options);
  } catch {
    throw new PreflightInfrastructureFailure('github_requester', 'configuration_invalid');
  }
}

export async function runCrawlerGenerationDispatchCli(argv = process.argv.slice(2), env = process.env, readPat = readCorpusGitHubPat) {
  const { mode, values } = parseArguments(argv);
  if (mode === 'preflight') {
    let result;
    try {
      const request = await createPreflightRequester(env, readPat);
      result = await runPreflight({
        request,
        contractPath: path.resolve(values['--contract']),
        observerPath: path.resolve(values['--observer']),
        siteMainCommit: env.GITHUB_SHA,
        onTransientMismatch: ({ attempt, nextAttempt, maxAttempts, delayMs, reasons }) => {
          process.stderr.write(
            `::notice::crawler generation preflight transient lineage skew on attempt ${attempt}/${maxAttempts}`
            + ` (${reasons.join(',')}); retrying attempt ${nextAttempt} after ${delayMs}ms\n`,
          );
        },
      });
    } catch (error) {
      const diagnostic = error instanceof PreflightInfrastructureFailure
        ? error.diagnostic
        : { stage: 'preflight', code: 'unexpected_failure' };
      // The declared pause of the former corpus transport is a state, not a
      // failure: the daily wave runs on the crawler VM with its own schedule
      // (infra/crawler-runner/vm/schedule.json). Every other stage stays blocked.
      const paused = diagnostic.stage === CORPUS_PAUSED_STAGE;
      result = {
        ready: false,
        dispatchMode: paused ? 'paused' : 'blocked',
        corpusCodeCommit: null,
        reasons: [paused ? CORPUS_PAUSED_STAGE : 'preflight_infrastructure_error'],
        diagnostic,
      };
      process.stderr.write(`::${paused ? 'notice' : 'error'}::crawler generation preflight diagnostic ${JSON.stringify(diagnostic)}\n`);
    }
    const reasonText = result.reasons?.length > 0 ? result.reasons.join(',') : 'none';
    const fallback = result.siteCodeFallback ?? null;
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, formatPreflightStepOutputs(result));
    if (env.GENERATION_PREFLIGHT_OUTPUT) {
      writeJsonAtomic(env.GENERATION_PREFLIGHT_OUTPUT, result, { compact: true });
    }
    if (result.ready && (result.warnings ?? []).includes('corpus_mirror_lockstep_pending')) {
      process.stderr.write(
        `::warning::crawler generation mirror ahead of ${CALLER_REPOSITORY}@${result.corpusCodeCommit}`
        + ' — lockstep still propagating, dispatching the corpus generation pinned at that commit\n',
      );
    }
    if (result.ready && (result.warnings ?? []).includes('site_contract_compatibility_fallback')) {
      process.stderr.write(
        `::warning::crawler generation contract mismatch; dispatching compatible site commit ${result.siteCodeCommit}`
        + ` against ${CALLER_REPOSITORY}@${result.corpusCodeCommit}`
        + ` (site main=${fallback?.siteMainCommit ?? 'unknown'}, commits behind main=${fallback?.commitsBehindMain ?? 'unknown'},`
        + ` strategy=${fallback?.strategy ?? 'unknown'}, reason=${fallback?.reason ?? 'unknown'})\n`,
      );
    }
    const paused = result.dispatchMode === 'paused';
    if (!result.ready && !paused) {
      process.stderr.write(
        `::error::crawler generation preflight blocked (mode=${result.dispatchMode}, reasons=${reasonText})\n`,
      );
    } else if (result.reconciliation) {
      process.stderr.write(
        `::notice::crawler generation preflight aligned after ${result.reconciliation.attempts}`
        + `/${result.reconciliation.maxAttempts} bounded attempts\n`,
      );
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ready && !paused) process.exitCode = 1;
    return result;
  }

  const generationToken = values['--generation-token'];
  let request;
  try {
    request = createGitHubActionsRequester(await dispatchRequesterOptions(env, readPat));
  } catch {
    request = async () => { throw new Error('dispatch_api_unavailable'); };
  }
  if (mode === 'cleanup-ref') {
    const result = await cleanupCrawlerGenerationDispatchRef({
      request,
      generationToken,
      corpusCodeCommit: values['--corpus-code-commit'],
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  }

  const checkpointPath = safeCheckpoint(values);
  if (mode === 'dispatch-groups') {
    const contract = JSON.parse(fs.readFileSync(path.resolve(values['--contract']), 'utf8'));
    const groupIds = deriveCrawlerGroupIdsFromContract(contract);
    const dryRun = values['--dry-run'] === 'true';
    const shadowReady = values['--shadow-ready'] === 'true';
    if (!['true', 'false'].includes(values['--shadow-ready'])
        || !['true', 'false'].includes(values['--dry-run'])) {
      throw new TypeError('Dispatch booleans must be true or false');
    }
    if (!shadowReady) throw new Error('crawler_generation_preflight_not_ready');
    const rateLimitWaiter = createRateLimitWaiter({
      maxWaitMs: resolveRateLimitMaxWaitMs(env.CRAWLER_GENERATION_RATE_LIMIT_MAX_WAIT_SECONDS),
    });
    const delaySeconds = Number(values['--delay-seconds']);
    const failureTolerance = Number(values['--failure-tolerance']);
    if (!Number.isInteger(delaySeconds) || delaySeconds < 10 || delaySeconds > 90) {
      throw new TypeError('Dispatch delay must be an integer from 10 to 90 seconds');
    }
    if (!Number.isInteger(failureTolerance) || failureTolerance < 0 || failureTolerance > groupIds.length) {
      throw new TypeError('Dispatch failure tolerance is invalid');
    }
    if (!dryRun) {
      // Before any call to the corpus: a drained PAT is waited out (free
      // GET /rate_limit), not discovered one refused write at a time.
      await waitForRateLimitBudget({
        request,
        waiter: rateLimitWaiter,
        minRemaining: resolveRateLimitMinRemaining(env.CRAWLER_GENERATION_RATE_LIMIT_MIN_REMAINING),
      });
      const reaper = await reapStaleCrawlerGenerationDispatchRefs({
        request,
        currentGenerationToken: generationToken,
      }).catch(() => ({ status: 'reaper_failed', listed: 0, reaped: 0, preserved: 0, truncated: false }));
      process.stderr.write(`::notice::crawler generation ref reaper ${JSON.stringify(reaper)}\n`);
      await ensureCrawlerGenerationDispatchRef({
        request,
        generationToken,
        corpusCodeCommit: values['--corpus-code-commit'],
        rateLimitWaiter,
      });
    }
    const publishRelayGrant = createCrawlerGenerationRelayGrantPublisher();
    const result = await runCrawlerGenerationDispatchWave({
      generationToken,
      siteCodeCommit: values['--site-code-commit'],
      corpusCodeCommit: COMMIT_RE.test(values['--corpus-code-commit'])
        ? values['--corpus-code-commit']
        : null,
      shadowReady: true,
      checkpointPath,
      delayMs: dryRun ? 0 : delaySeconds * 1000,
      groupIds,
      dispatch: dryRun
        ? async () => ({ status: 'missing', runId: null })
        : ({ group, workflowFile, inputs }) => dispatchWorkflowOnce({
          repository: CALLER_REPOSITORY,
          workflowFile,
          group,
          generationToken,
          corpusCodeCommit: values['--corpus-code-commit'],
          inputs,
          request,
          allowReconciliation: true,
          onRunAdmitted: publishRelayGrant,
          groupIds,
          identityForRunId: (runId) => crawlerGenerationWorkflowIdentity(
            group, generationToken, runId, values['--corpus-code-commit'],
          ),
        }),
    });
    const failures = groupIds.filter((group) => !ACCEPTED_STATUSES.has(result.dispatchDiagnostics[group].status)).length;
    if (env.GITHUB_OUTPUT) {
      fs.appendFileSync(env.GITHUB_OUTPUT, 'shadow_ready=true\n');
    }
    process.stdout.write(`${JSON.stringify({ mode: result.dispatchMode ?? 'shadow', failures })}\n`);
    if (!dryRun && failures > failureTolerance) process.exitCode = 1;
    return result;
  }

  const contract = JSON.parse(fs.readFileSync(path.resolve(values['--contract']), 'utf8'));
  const groupIds = deriveCrawlerGroupIdsFromContract(contract);
  const sentinel = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
  if (!validateCrawlerGenerationSentinel(sentinel, groupIds).valid
      || sentinel.generationToken !== generationToken
      || Buffer.byteLength(canonicalJson(sentinel)) > MAX_SENTINEL_BYTES) {
    throw new TypeError('Invalid crawler generation sentinel checkpoint');
  }
  const outcome = await dispatchWorkflowOnce({
    repository: CALLER_REPOSITORY,
    workflowFile: OBSERVER_WORKFLOW_FILE,
    generationToken,
    corpusCodeCommit: sentinel.corpusCodeCommit,
    inputs: {
      generation_token: sentinel.generationToken,
      site_code_commit: sentinel.siteCodeCommit,
      registry_json: canonicalJson(sentinel),
    },
    request,
  });
  if (env.GITHUB_OUTPUT) {
    fs.appendFileSync(env.GITHUB_OUTPUT, `accepted=${ACCEPTED_STATUSES.has(outcome.status)}\n`);
  }
  process.stdout.write(`${JSON.stringify(outcome)}\n`);
  if (!ACCEPTED_STATUSES.has(outcome.status)) process.exitCode = 1;
  return outcome;
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  runCrawlerGenerationDispatchCli().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}
