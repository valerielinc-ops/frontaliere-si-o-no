#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import {
  SITE_MAIN_REF,
  SITE_REPOSITORY,
  createGroupTerminalManifest,
  digestDocument,
} from './lib/crawler-generation-contract.mjs';
import {
  createCrawlerGenerationLedgerEntry,
  validateCrawlerGenerationLedgerEntry,
} from './lib/crawler-generation-ledger.mjs';
import { isCrawlerGroupId } from './lib/crawler-generation-group-ids.mjs';
import {
  MAX_RECEIPT_BYTES,
  assertSafeRunnerReportOutput,
  validateCrawlerGenerationReceipt,
} from './lib/crawler-generation-receipt.mjs';
import { isCrawlerGenerationToken } from './lib/crawler-generation-token.mjs';

const GIT_TIMEOUT_MS = 30_000;
// Policy di fetch di main. Sulla VM, nell'ondata crawler-wave-hu4j1 del 17–18 dicembre 2026,
// il primo tentativo con --depth=50 ha raggiunto il timeout di 60 s in 24 gruppi su 24.
// I retry sono riusciti in 0,7–1,3 s oppure sono scaduti (8 gruppi con remote_fetch_failed).
// Nello stesso clone e sullo stesso remoto, pochi secondi dopo, il fetch senza --depth
// ha impiegato 1.075 ms nel gruppo 15 e 0,7–1,1 s negli altri casi misurati.
// Due prove locali non hanno riprodotto il timeout e la causa precisa resta ignota.
// Il primo fetch rispetta il confine shallow esistente. Si approfondisce solo se una
// ricevuta non è antenata della punta, con 3 tentativi per variante e budget totale di 180 s.
export const DEFAULT_REMOTE_FETCH_POLICY = Object.freeze({
  depths: Object.freeze([400, 2000]),
  attemptTimeoutMs: 60_000,
  maxAttempts: 3,
  backoffMs: Object.freeze([2_000, 5_000]),
  totalBudgetMs: 180_000,
});
const STDERR_EXCERPT_CHARS = 600;
export const CRAWLER_GENERATION_LEDGER_PATH = 'data/crawler-generation-ledger.jsonl';

function safeLedgerPath(cwd, requestedPath = CRAWLER_GENERATION_LEDGER_PATH) {
  if (typeof requestedPath !== 'string' || requestedPath.length === 0 || path.isAbsolute(requestedPath)
      || requestedPath.includes('\\')) throw new TypeError('Crawler generation ledger path must be a relative POSIX path');
  const parts = requestedPath.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) {
    throw new TypeError('Crawler generation ledger path escapes the repository');
  }
  const repositoryRoot = fs.realpathSync(runGit(cwd, ['rev-parse', '--show-toplevel']).trim());
  const target = path.resolve(repositoryRoot, ...parts);
  const relative = path.relative(repositoryRoot, target);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
    throw new TypeError('Crawler generation ledger path escapes the repository');
  }
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const realParent = fs.realpathSync(parent);
  const parentRelative = path.relative(repositoryRoot, realParent);
  if (parentRelative.startsWith(`..${path.sep}`) || parentRelative === '..' || path.isAbsolute(parentRelative)) {
    throw new TypeError('Crawler generation ledger parent escapes the repository');
  }
  if (fs.existsSync(target) && (!fs.statSync(target).isFile() || fs.lstatSync(target).isSymbolicLink())) {
    throw new TypeError('Crawler generation ledger must be a regular file');
  }
  return target;
}

function markManifestInvalid(manifest, reason) {
  const { digest: _digest, ...payload } = manifest;
  payload.reasons = [...new Set([...payload.reasons, reason])].sort();
  payload.valid = false;
  return { ...payload, digest: digestDocument(payload) };
}

export { createCrawlerGenerationLedgerEntry, validateCrawlerGenerationLedgerEntry };

export function readCrawlerGenerationLedger(cwd, requestedPath = CRAWLER_GENERATION_LEDGER_PATH) {
  const target = safeLedgerPath(cwd, requestedPath);
  if (!fs.existsSync(target)) return [];
  const raw = fs.readFileSync(target, 'utf8');
  if (raw.length === 0) return [];
  if (!raw.endsWith('\n')) throw new TypeError('Crawler generation ledger has a partial final record');
  const entries = [];
  for (const [index, line] of raw.split('\n').slice(0, -1).entries()) {
    if (line.length === 0) throw new TypeError(`Crawler generation ledger has an empty record at line ${index + 1}`);
    let entry;
    try { entry = JSON.parse(line); } catch { throw new TypeError(`Crawler generation ledger has invalid JSON at line ${index + 1}`); }
    const validation = validateCrawlerGenerationLedgerEntry(entry);
    if (!validation.valid) throw new TypeError(`Crawler generation ledger record ${index + 1} is invalid: ${validation.errors.join(', ')}`);
    entries.push(entry);
  }
  return entries;
}

export function appendCrawlerGenerationLedger(cwd, manifest, requestedPath = CRAWLER_GENERATION_LEDGER_PATH, memberCrawlOutcomes) {
  const target = safeLedgerPath(cwd, requestedPath);
  readCrawlerGenerationLedger(cwd, requestedPath);
  const entry = createCrawlerGenerationLedgerEntry(manifest, memberCrawlOutcomes);
  const validation = validateCrawlerGenerationLedgerEntry(entry);
  if (!validation.valid) throw new TypeError(`Cannot append invalid crawler generation ledger record: ${validation.errors.join(', ')}`);
  fs.appendFileSync(target, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'a' });
  return entry;
}

const MEMBER_CRAWL_EXIT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const MEMBER_CRAWL_EXIT_MAX_BYTES = 16;
const RUNNER_SHUTDOWN_EXIT = 143;

/**
 * File name of one member's crawl-exit signal inside the group state
 * directory, or null for an id the reader would never accept. Shared with the
 * writer (scripts/generate-crawler-group-workflows.mjs bakes it into each
 * member worker), so reader and writer cannot drift apart on the key.
 */
export function memberCrawlExitFileName(crawlerId) {
  return typeof crawlerId === 'string' && MEMBER_CRAWL_EXIT_ID_RE.test(crawlerId)
    ? `${crawlerId}.crawl-exit`
    : null;
}

export function memberCrawlWatchdogFileName(crawlerId) {
  return typeof crawlerId === 'string' && MEMBER_CRAWL_EXIT_ID_RE.test(crawlerId)
    ? `${crawlerId}.watchdog`
    : null;
}

/**
 * Read each member's CRAWL exit (`<crawlerId>.crawl-exit`, one integer on one
 * line) from the group state directory. A valid launcher watchdog marker is
 * the one fallback: when the crawl-exit is absent it proves the crawl was
 * stopped before completion. Empty, oversized, non-numeric or unreadable
 * crawl-exit files remain `unknown`, and so does anything not a regular file.
 * The file key is the roster crawler id
 * (`JOBS_HOUSEKEEPING_SCOPE`, the identity receipts carry), NOT the launcher
 * slug: for the step-id overrides they differ (group-07 launches `guess` with
 * scope `guess-europe`, `vf` with `vf-international-the-north-face-timberland`).
 * The writer (CR-04b: the member body generated by
 * scripts/generate-crawler-group-workflows.mjs, through the
 * `CRAWLER_MEMBER_CRAWL_EXIT_FILE` path its worker exports) writes
 * `$state_dir/<JOBS_HOUSEKEEPING_SCOPE>.crawl-exit` (memberCrawlExitFileName),
 * and the launcher writes the watchdog marker under the same id using
 * memberCrawlWatchdogFileName; a slug-keyed file reads as `unknown` and keeps
 * `receipt_missing` (fail closed).
 * The member `<slug>.status` file is deliberately NOT consulted: it is the
 * exit of the whole member body, which is non-zero also when the crawl
 * succeeded and the commit descriptor failed, the very loss the delivery gate
 * must keep red.
 */
export function readMemberCrawlOutcomes(stateDir, crawlerIds) {
  const outcomes = {};
  for (const crawlerId of Array.isArray(crawlerIds) ? crawlerIds : []) {
    const fileName = memberCrawlExitFileName(crawlerId);
    if (fileName === null) continue;
    let outcome = 'unknown';
    let crawlExitMissing = false;
    try {
      const exitPath = path.join(stateDir, fileName);
      const stat = fs.lstatSync(exitPath);
      if (stat.isFile() && stat.size > 0 && stat.size <= MEMBER_CRAWL_EXIT_MAX_BYTES) {
        const raw = fs.readFileSync(exitPath, 'utf8').replace(/\r?\n$/, '');
        if (/^(?:0|[1-9][0-9]{0,2})$/.test(raw) && Number(raw) <= 255) {
          const exit = Number(raw);
          outcome = exit === 0 ? 'crawl_ok' : exit === RUNNER_SHUTDOWN_EXIT ? 'systemic' : 'crawl_failed';
        }
      }
    } catch (error) {
      crawlExitMissing = error?.code === 'ENOENT';
    }
    // The launcher writes this marker only when its outer worker watchdog
    // stopped the process (124/137). That proves the crawl did not finish if
    // the crawl-only signal is absent; a present crawl-exit remains primary,
    // because a watchdog can fire later while committing an already-finished
    // crawl. Invalid/unreadable crawl-exit files stay unknown (fail closed).
    if (crawlExitMissing) {
      try {
        const watchdogPath = path.join(stateDir, memberCrawlWatchdogFileName(crawlerId));
        const stat = fs.lstatSync(watchdogPath);
        if (stat.isFile() && stat.size > 0 && stat.size <= MEMBER_CRAWL_EXIT_MAX_BYTES) {
          const minutes = fs.readFileSync(watchdogPath, 'utf8').replace(/\r?\n$/, '');
          if (/^[1-9][0-9]{0,2}$/.test(minutes)) outcome = 'crawl_failed';
        }
      } catch { /* absent or unreadable watchdog marker: unknown */ }
    }
    outcomes[crawlerId] = outcome;
  }
  return outcomes;
}

/**
 * Group state directory shared with the generated member launchers
 * (`<slug>.status` lives there; `<crawlerId>.crawl-exit` goes there too,
 * keyed by `JOBS_HOUSEKEEPING_SCOPE`, see readMemberCrawlOutcomes).
 */
export function memberCrawlStateDir(runnerTemp, group) {
  return path.join(runnerTemp, 'crawler-generation', `group-${group}`);
}

function runGit(cwd, args, encoding = 'utf8', timeout = GIT_TIMEOUT_MS) {
  return execFileSync('git', args, {
    cwd,
    encoding,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    killSignal: 'SIGTERM',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

function commitFile(cwd, commit, filePath) {
  const listing = runGit(cwd, ['ls-tree', '-z', commit, '--', filePath], null);
  if (listing.length === 0) return { state: 'absent', blobOid: null };
  return { state: 'present', blobOid: runGit(cwd, ['rev-parse', `${commit}:${filePath}`]).trim() };
}

function receiptMatchesCommit(cwd, receipt) {
  try {
    runGit(cwd, ['cat-file', '-e', `${receipt.commit}^{commit}`]);
    if (receipt.outcome !== 'noop' && runGit(cwd, ['rev-parse', `${receipt.commit}^`]).trim() !== receipt.remoteBaseCommit) {
      return false;
    }
  } catch {
    return false;
  }
  return receipt.files.every((file) => {
    const actual = commitFile(cwd, receipt.commit, file.path);
    return actual.state === file.state && actual.blobOid === file.blobOid;
  });
}

function receiptIsAncestor(cwd, receipt, remoteCommit) {
  try {
    runGit(cwd, ['merge-base', '--is-ancestor', receipt.commit, remoteCommit]);
    return true;
  } catch {
    return false;
  }
}

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Strip anything that looks like a credential from text that is about to reach a CI log. */
export function redactForLog(text) {
  return String(text)
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1***@')
    .replace(/x-access-token:[^\s@]+/gi, 'x-access-token:***')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, '***');
}

function describeGitFailure(error) {
  const parts = [];
  if (error?.code === 'ETIMEDOUT') parts.push('timed out');
  else if (error?.signal) parts.push(`signal=${error.signal}`);
  else if (typeof error?.status === 'number') parts.push(`exit=${error.status}`);
  else if (error?.code) parts.push(`code=${error.code}`);
  const stderr = typeof error?.stderr === 'string' ? error.stderr
    : Buffer.isBuffer(error?.stderr) ? error.stderr.toString('utf8') : '';
  const detail = (stderr.trim() || String(error?.message ?? error ?? '').trim())
    .replace(/\s*\r?\n\s*/g, ' | ');
  const excerpt = detail.length > STDERR_EXCERPT_CHARS ? `...${detail.slice(-STDERR_EXCERPT_CHARS)}` : detail;
  if (excerpt) parts.push(`git: ${redactForLog(excerpt)}`);
  return parts.join('; ') || 'unknown error';
}

/**
 * Fetch the tip of the remote main and return its commit. Preserves the existing shallow boundary and deepens
 * (`policy.depths`) only while a receipt commit is not yet an ancestor of the tip, so the
 * ancestry check has the history it needs without paying for 2000 commits every time. Each
 * fetch is retried a bounded number of times with backoff inside a total time budget.
 * Throws the last git error when a fetch keeps failing: the caller records that as
 * `remote_fetch_failed` (never a success).
 */
function fetchRemoteMain(cwd, remoteName, receipts, policy, log) {
  const now = policy.now ?? Date.now;
  const sleep = policy.sleep ?? sleepSync;
  const startedAt = now();
  let remoteCommit = null;
  for (const depth of [null, ...policy.depths]) {
    const mode = depth === null ? 'mode=plain' : `depth=${depth}`;
    const fetchArgs = ['fetch', '--no-tags'];
    if (depth !== null) fetchArgs.push(`--depth=${depth}`);
    fetchArgs.push(remoteName, 'main');
    let fetched = false;
    let lastError;
    for (let attempt = 1; attempt <= policy.maxAttempts; attempt += 1) {
      const remaining = policy.totalBudgetMs - (now() - startedAt);
      if (remaining <= 0) break;
      const attemptStartedAt = now();
      try {
        runGit(cwd, fetchArgs, 'utf8',
          Math.min(policy.attemptTimeoutMs, remaining));
        remoteCommit = runGit(cwd, ['rev-parse', `${remoteName}/main`]).trim();
        log(`finalizer: remote fetch ok ${mode} attempt=${attempt}/${policy.maxAttempts} `
          + `in ${now() - attemptStartedAt}ms tip=${remoteCommit.slice(0, 12)}`);
        fetched = true;
        break;
      } catch (error) {
        lastError = error;
        const elapsed = now() - attemptStartedAt;
        const wait = policy.backoffMs[Math.min(attempt - 1, policy.backoffMs.length - 1)] ?? 0;
        const willRetry = attempt < policy.maxAttempts && policy.totalBudgetMs - (now() - startedAt) > wait;
        log(`finalizer: remote fetch failed ${mode} attempt=${attempt}/${policy.maxAttempts} `
          + `after ${elapsed}ms: ${describeGitFailure(error)}${willRetry ? `; retrying in ${wait}ms` : ''}`);
        if (!willRetry) break;
        sleep(wait);
      }
    }
    if (!fetched) {
      throw lastError ?? new Error(`remote fetch budget of ${policy.totalBudgetMs}ms exhausted`);
    }
    if (receipts.every((receipt) => receiptIsAncestor(cwd, receipt, remoteCommit))) return remoteCommit;
    log(`finalizer: receipt commit not reachable after ${mode}; deepening`);
  }
  return remoteCommit;
}

function loadReceipts(receiptsDir, expectedCrawlerIds, generationToken, reasons) {
  const expected = new Set(expectedCrawlerIds);
  const receipts = [];
  if (!isCrawlerGenerationToken(generationToken)) {
    // Distinct from a bad receipt file: this group's own dispatch never
    // carried a token (e.g. a caller job resolved a reusable-workflow ref
    // pinned to an old, pre-token-binding definition mid-rollout). Fails
    // closed exactly like `receipt_invalid`, but tagged so on-call can tell
    // a rollout race apart from a tampered/corrupt receipt.
    reasons.push('generation_token_missing');
    return receipts;
  }
  let entries = [];
  try {
    entries = fs.readdirSync(receiptsDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') reasons.push('receipt_invalid');
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      reasons.push('receipt_invalid');
      continue;
    }
    const crawlerId = entry.name.slice(0, -5);
    if (!expected.has(crawlerId)) {
      reasons.push('receipt_invalid');
      continue;
    }
    try {
      const receiptPath = path.join(receiptsDir, entry.name);
      if (fs.statSync(receiptPath).size > MAX_RECEIPT_BYTES + 1) {
        reasons.push('receipt_invalid');
        continue;
      }
      const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
      if (receipt.crawlerId !== crawlerId || receipt.generationToken !== generationToken ||
          !validateCrawlerGenerationReceipt(receipt, { allowLegacyV1: false }).valid) {
        reasons.push('receipt_invalid');
      } else {
        receipts.push(receipt);
      }
    } catch {
      reasons.push('receipt_invalid');
    }
  }
  return receipts;
}

/** Build a report from exact private-index receipts; the stale worktree is deliberately ignored. */
export function finalizeCrawlerGroup(input) {
  const expectedCrawlers = Array.isArray(input.expectedCrawlers) ? [...input.expectedCrawlers] : [];
  const expectedCrawlerIds = expectedCrawlers.map((entry) => entry?.crawlerId);
  const memberCrawlOutcomes = input.runnerTemp && isCrawlerGroupId(input.group)
    ? readMemberCrawlOutcomes(memberCrawlStateDir(input.runnerTemp, input.group), expectedCrawlerIds)
    : {};
  const expectedPrimarySlices = Object.fromEntries(expectedCrawlers.flatMap((entry) => (
    typeof entry?.crawlerId === 'string' && typeof entry?.primarySlice === 'string'
      ? [[entry.crawlerId, entry.primarySlice]] : []
  )));
  const additionalReasons = [];
  let receipts = [];
  let remoteCommit = null;
  const remoteSliceOids = {};

  const log = typeof input.log === 'function' ? input.log : (line) => process.stderr.write(`${line}\n`);
  const fetchPolicy = { ...DEFAULT_REMOTE_FETCH_POLICY, ...input.remoteFetch };
  let manifest;
  let step = 'load_receipts';
  const startedAt = Date.now();
  try {
    receipts = loadReceipts(input.receiptsDir, expectedCrawlerIds, input.generationToken, additionalReasons);
    step = 'remote_fetch';
    remoteCommit = fetchRemoteMain(input.cwd, input.remoteName, receipts, fetchPolicy, log);

    step = 'receipt_verification';
    // Le slice si confrontano con la testa di main. Quelle del commit intermedio del gruppo si osservano al loro
    // commit: fino alla fine del gruppo un altro scrittore puo' aggiornarle senza che la consegna sia persa
    // (antenato della testa e blob nel commit si verificano comunque).
    const earlyCrawlerIds = new Set(input.earlyCrawlerIds ?? []);
    for (const receipt of receipts) {
      if (!receiptMatchesCommit(input.cwd, receipt)) additionalReasons.push('receipt_blob_mismatch');
      if (!receiptIsAncestor(input.cwd, receipt, remoteCommit)) additionalReasons.push('receipt_commit_not_ancestor');
      for (const file of receipt.files) {
        if (file.path.startsWith('data/jobs/by-crawler/') && file.path.endsWith('.json')) {
          const observedAt = earlyCrawlerIds.has(receipt.crawlerId) ? receipt.commit : remoteCommit;
          remoteSliceOids[file.path] = commitFile(input.cwd, observedAt, file.path).blobOid;
        }
      }
    }
  } catch (error) {
    // The reason stays the same as before (a failed fetch is still `remote_fetch_failed`);
    // what changes is that the cause now reaches the log instead of being swallowed.
    log(`finalizer: group=${input.group} step=${step} failed after ${Date.now() - startedAt}ms: ${describeGitFailure(error)}`);
    additionalReasons.push(remoteCommit === null ? 'remote_fetch_failed' : 'manifest_internal_error');
  }

  try {
    manifest = createGroupTerminalManifest({
      group: input.group,
      generationToken: input.generationToken ?? null,
      callerRepository: input.callerRepository,
      callerRunId: input.callerRunId,
      callerRunAttempt: input.callerRunAttempt,
      waitOutcome: input.waitOutcome,
      checkedAt: input.checkedAt,
      remoteRepository: input.remoteRepository,
      remoteRef: input.remoteRef,
      remoteCommit,
      expectedCrawlerIds,
      expectedPrimarySlices,
      receipts,
      remoteSliceOids,
      additionalReasons,
      memberCrawlOutcomes,
    });
  } catch {
    manifest = createGroupTerminalManifest({
      group: input.group,
      generationToken: input.generationToken ?? null,
      callerRepository: input.callerRepository,
      callerRunId: input.callerRunId,
      callerRunAttempt: input.callerRunAttempt,
      waitOutcome: input.waitOutcome,
      checkedAt: input.checkedAt,
      remoteRepository: SITE_REPOSITORY,
      remoteRef: SITE_MAIN_REF,
      remoteCommit: null,
      expectedCrawlerIds: expectedCrawlerIds.length > 0 ? expectedCrawlerIds : ['invalid-roster'],
      expectedPrimarySlices: expectedCrawlerIds.length > 0 ? expectedPrimarySlices : { 'invalid-roster': 'data/jobs/by-crawler/invalid-roster.json' },
      receipts: [],
      remoteSliceOids: {},
      additionalReasons: ['manifest_internal_error'],
    });
  }
  try {
    appendCrawlerGenerationLedger(input.cwd, manifest, input.ledgerPath, memberCrawlOutcomes);
  } catch (error) {
    // A corrupt durable history must block readiness, but it must not prevent
    // the terminal manifest from being written and uploaded for diagnosis.
    manifest = markManifestInvalid(manifest, 'ledger_persistence_failed');
    process.stderr.write(`Crawler generation ledger persistence failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return manifest;
}

function requiredEnv(name) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`Missing ${name}`);
  return value;
}

export function runCrawlerGroupGenerationFinalizerCli() {
  const expectedCrawlers = JSON.parse(requiredEnv('CRAWLER_GENERATION_EXPECTED_CRAWLERS'));
  const runnerTemp = requiredEnv('RUNNER_TEMP');
  const group = requiredEnv('CRAWLER_GENERATION_GROUP');
  const outputPath = assertSafeRunnerReportOutput(
    process.cwd(), runnerTemp, path.resolve(requiredEnv('CRAWLER_GENERATION_OUTPUT')), 'crawler-generation',
  );
  const receiptDirectory = requiredEnv('CRAWLER_GENERATION_RECEIPT_DIR');
  const receiptsDir = assertSafeRunnerReportOutput(
    process.cwd(),
    runnerTemp,
    path.isAbsolute(receiptDirectory)
      ? path.resolve(receiptDirectory)
      : path.resolve(runnerTemp, receiptDirectory),
    path.join('crawler-generation', 'receipts'),
  );
  const manifest = finalizeCrawlerGroup({
    cwd: process.cwd(),
    group,
    generationToken: requiredEnv('CRAWLER_GENERATION_TOKEN'),
    callerRepository: requiredEnv('CRAWLER_GENERATION_CALLER_REPOSITORY'),
    callerRunId: requiredEnv('CRAWLER_GENERATION_CALLER_RUN_ID'),
    callerRunAttempt: Number(requiredEnv('CRAWLER_GENERATION_CALLER_RUN_ATTEMPT')),
    waitOutcome: requiredEnv('CRAWLER_GENERATION_WAIT_OUTCOME'),
    checkedAt: process.env.CRAWLER_GENERATION_CHECKED_AT || new Date().toISOString(),
    remoteRepository: SITE_REPOSITORY,
    remoteName: 'origin',
    remoteRef: SITE_MAIN_REF,
    expectedCrawlers,
    receiptsDir,
    runnerTemp,
    ledgerPath: process.env.CRAWLER_GENERATION_LEDGER_PATH || CRAWLER_GENERATION_LEDGER_PATH,
    earlyCrawlerIds: (process.env.CRAWLER_GENERATION_EARLY_CRAWLERS || '').split(',').filter(Boolean),
  });
  writeJsonAtomic(outputPath, manifest, { compact: true });
  process.stdout.write(`${JSON.stringify({ valid: manifest.valid, reasons: manifest.reasons })}\n`);
  return manifest;
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  try {
    runCrawlerGroupGenerationFinalizerCli();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
