import fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as net from './bridge-transport.mjs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  FORCE_KILL_GRACE_MS,
  isChildRunning,
  requestChildTermination,
} from './child-lifecycle.mjs';

export { FORCE_KILL_GRACE_MS };

export const MAX_REQUEST_BYTES = 64 * 1024;
export const MAX_OUTPUT_BYTES = 1024 * 1024;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_ACTIVE_CONNECTIONS = 8;
export const SOCKET_TIMEOUT_MS = 30_000;
export const CHILD_TIMEOUT_MS = 120_000;
export const RESPONSE_TIMEOUT_MS = SOCKET_TIMEOUT_MS + CHILD_TIMEOUT_MS;
export const SHUTDOWN_TIMEOUT_MS = FORCE_KILL_GRACE_MS + 500;
export const MAX_REVIEW_ATTEMPTS = 3;

// GitHub may return a transient 5xx after accepting a review POST.  Only the
// review operation gets a retry: issue/PR creation, comments and edits remain
// strictly one-shot because repeating those blindly can duplicate state.
const REVIEW_RETRY_DELAYS_MS = Object.freeze([1_000, 3_000]);
const TRANSIENT_REVIEW_FAILURE_RE = /\b5\d{2}\b|bad gateway|service unavailable|gateway timeout|something went wrong/i;

const allowedCommands = new Set(['api', 'issue', 'label', 'pr', 'run', 'search']);
const allowedSubcommands = new Map([
  ['issue', new Set(['view', 'list', 'create', 'comment', 'edit'])],
  ['label', new Set(['list', 'create'])],
  ['pr', new Set(['view', 'list', 'diff', 'comment', 'create', 'edit', 'review'])],
  ['run', new Set(['list', 'view'])],
  ['search', new Set(['issues'])],
]);
// Pinned to `scripts/lib/corpus-identity.json` (fullName) by tests/corpus-identity.test.ts: this
// module is copied on its own into the bridge scratch directory, so it cannot import the identity.
export const CORPUS_REPOSITORY = 'consolatoliechtenstein-art/frontaliere-articles';
// The corpus triage prompt may need read-only repository API endpoints for
// metadata that is not present in the prefetched bundle. Keep `api` available
// for GETs only; validateOperation/apiMethodError and validateApiEndpoint
// still reject every mutation and every endpoint outside this exact repo.
const corpusAllowedCommands = new Set(['api', 'issue']);
const corpusAllowedSubcommands = new Map([
  ['issue', new Set(['view', 'list', 'create', 'comment', 'edit'])],
]);
const mutatingSubcommands = new Map([
  ['issue', new Set(['create', 'comment', 'edit'])],
  ['label', new Set(['create'])],
  ['pr', new Set(['comment', 'create', 'edit', 'review'])],
]);
const operationValueFlags = new Set([
  '--repo', '-R', '--hostname', '--method', '-X', '--header', '-H', '--input', '--template',
  '--body-file', '--body', '--title', '--label', '--add-label', '--remove-label',
  '--color', '--description', '--json', '--jq', '--limit', '--state', '--match',
  '--workflow', '--branch', '--status', '--name', '--head', '--base', '--field',
  '--search', '--comment', '--milestone', '--assignee', '--project',
  '-F', '-f', '--raw-field',
]);
const blockedMutationFlags = new Set([
  '--close', '--reopen', '--lock', '--unlock', '--delete', '--delete-branch',
  '--reason', '--admin', '--merge', '--squash', '--rebase', '--approve',
  '--request-changes', '--dismiss', '--cancel',
]);
const blockedCommands = new Set([
  'auth', 'config', 'alias', 'extension', 'secret', 'secrets', 'variable',
  'variables', 'ssh-key', 'ssh-keys', 'gpg-key', 'gpg-keys', 'gist',
]);
const blockedApiPath = /(?:^|[/?])(secrets?|variables?|installations?|apps?|hooks?|ssh[_-]?keys?|gpg[_-]?keys?|settings)(?:[/?]|$)/i;
const blockedFlags = new Set([
  '--debug', '--verbose', '--trace', '--output', '-o', '--config', '--insecure-storage',
  '--with-token', '--pinentry-mode', '--jq', '--include', '--exclude',
]);
const fileFlags = new Set(['--body-file', '--input', '--template']);
const fieldFlags = new Set(['-F', '--field', '-f', '--raw-field']);
const apiBodyFlags = new Set(['--input', '-F', '--field', '-f', '--raw-field']);
const absoluteUrlPattern = /^(?:[a-z][a-z0-9+.-]*:\/\/|\/\/)/i;
const apiEndpointValueFlags = new Set([
  '--method', '-X', '--header', '-H', '--hostname', '--repo', '-R',
  '--input', '--template', '-F', '--field', '-f', '--raw-field',
]);
const prBodyFileFlags = new Set(['--body-file', '-F']);
const prBodyInlineFlags = new Set(['--body', '-b']);
const MAX_PR_BODY_BYTES = 512 * 1024;
const IMPLEMENTED_HEADER_RE = /^[ \t]{0,3}#{2,3}[ \t]+Implementato\b/im;
const NON_IMPLEMENTED_HEADER_RE = /^[ \t]{0,3}#{2,3}[ \t]+Non[ \t]+implementato[^\n]*\(ancora\)/im;
const NON_IMPLEMENTED_ANY_HEADER_RE = /^[ \t]{0,3}#{2,3}[ \t]+Non[ \t]+implementato\b/im;
const CHAINED_PR_RE = /\bPR\s+concatenat[ao]\b/i;
const CHAINED_PR_NUMBER_RE = /\bPR\s+concatenat[ao]\s*#\s*\d+/i;
const BODY_STATE_RE = /\bin\s+questa\s+PR\b|\bPR\s+concatenat[ao]\s*#\s*\d+\b|\bper\s+scelta\b|\bby\s+construction\b|\bblocked\s*:\s*\S|\bfalso\s+positivo\b/i;
const DECISION_RE = /\bby\s+construction\b|\bper\s+(?:scelta|costruzione|design)\b|(?:è|e')\s+una\s+decisione\b|\bdi\s+proposito\b|\bdeliberat\w*|\bblocked\s*:\s*(?:decisione\s+del\s+proprietario|owner\s+decision)\b|(?<!\bnon\s+(?:è|sono|erano)\s+(?:un\s+|una\s+)?)\bfalso\s+positivo\b|(?<!\bnot\s+(?:a\s+)?)\bfalse\s+positive\b/iu;
const DECISION_REASON_RE = /\b(?:motivo|ragione|reason)\s*:\s*(.+?)(?=\s+\b(?:prossimo\s+passo|next\s+step|azione\s+successiva)\s*:|$)/iu;
const DECISION_NEXT_STEP_RE = /\b(?:prossimo\s+passo|next\s+step|azione\s+successiva)\s*:\s*(.+)$/iu;
const DECISION_PLACEHOLDER_RE = /(?:^|[\s:;,.!?()\[\]{}—–-])(?:<[^>]+>|\.\.\.|tbd|n\/a|da\s+(?:definire|decidere|valutare|fare))(?=$|[\s:;,.!?()\[\]{}—–-])/iu;
function stripDecisionFormatting(value) {
  return String(value ?? '').replace(/[*_~`]/gu, '');
}

function concreteDecisionValue(value) {
  const clean = stripDecisionFormatting(value).replace(/\s+/gu, ' ').trim();
  return clean.length >= 8
    && !DECISION_PLACEHOLDER_RE.test(clean)
    && /[\p{L}\p{N}]/u.test(clean);
}

function bodyTopLevelBullets(value) {
  const bullets = [];
  let current = '';
  for (const line of stripBodyNonContent(value).split('\n')) {
    if (/^[ \t]*[-*+][ \t]+\S/.test(line)) {
      if (current) bullets.push(current);
      current = line.trim();
    } else if (current && line.trim()) {
      current += ` ${line.trim()}`;
    }
  }
  if (current) bullets.push(current);
  return bullets;
}

function decisionDeferralViolation(bullet) {
  const clean = stripDecisionFormatting(bullet);
  if (!DECISION_RE.test(clean)) return false;
  const reason = clean.match(DECISION_REASON_RE)?.[1]?.trim() || '';
  const nextStep = clean.match(DECISION_NEXT_STEP_RE)?.[1]?.trim() || '';
  return !(concreteDecisionValue(reason) && concreteDecisionValue(nextStep));
}

function realRoot(value) {
  try { return fs.realpathSync(value); } catch { return ''; }
}

function commandIndexFor(args) {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    if (args[index] === '--repo' || args[index] === '-R' || args[index] === '--hostname') index += 2;
    else index += 1;
  }
  return index;
}

function markSideEffect(sideEffectFile) {
  if (!sideEffectFile || !path.isAbsolute(sideEffectFile)) return;
  fs.writeFileSync(sideEffectFile, 'gh\n', { flag: 'a', mode: 0o600 });
}

function normalizedHost(value) {
  const raw = String(value || '').trim();
  if (!raw || /[\u0000-\u001f\u007f\s]/.test(raw)) return '';
  try {
    const url = raw.includes('://') ? new URL(raw) : new URL(`https://${raw}`);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return '';
    return url.host.toLowerCase();
  } catch {
    return '';
  }
}

function repositoryName(value) {
  const raw = String(value || '').trim();
  return /^[^/\s]+\/[^/\s]+$/.test(raw) ? raw : '';
}

function optionValue(args, index, name) {
  const arg = args[index];
  if (arg === name) return { value: args[index + 1] || '', consumed: 1 };
  if (arg.startsWith(`${name}=`)) return { value: arg.slice(name.length + 1), consumed: 0 };
  return null;
}

function apiEndpoint(args, start) {
  for (let index = start; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') return args[index + 1] || '';
    if (!arg.startsWith('-')) return arg;
    if (!arg.includes('=') && apiEndpointValueFlags.has(arg)) index += 1;
  }
  return '';
}

function firstOperationArg(args, start) {
  for (let index = start; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') return args[index + 1] || '';
    if (!arg.startsWith('-')) return arg;
    if (!arg.includes('=') && operationValueFlags.has(arg)) index += 1;
  }
  return '';
}

/** Return whether a validated gh request can change remote state. */
export function isMutatingGhArgs(args) {
  if (!Array.isArray(args)) return false;
  const commandIndex = commandIndexFor(args);
  const command = args[commandIndex];
  return mutatingSubcommands.get(command)?.has(firstOperationArg(args, commandIndex + 1)) ?? false;
}

/** Return whether a request is the comment-style pull-request review call. */
export function isPullRequestReviewArgs(args) {
  if (!Array.isArray(args)) return false;
  const commandIndex = commandIndexFor(args);
  return args[commandIndex] === 'pr' && firstOperationArg(args, commandIndex + 1) === 'review';
}

/**
 * Return whether a request opens a pull request.  GitHub refuses a second
 * open PR on the same head only once the first is stored: two concurrent
 * POSTs both pass.  On 2026-10-01 (run 36884791182) Codex re-ran
 * `gh pr create` while the first call was still inside the sibling gate,
 * its `gh pr list --head` saw nothing yet, and both calls opened a PR on
 * `fix/issue-10752` within the same second (#10780 and #10781).
 */
export function isPullRequestCreateArgs(args) {
  if (!Array.isArray(args)) return false;
  const commandIndex = commandIndexFor(args);
  return args[commandIndex] === 'pr' && firstOperationArg(args, commandIndex + 1) === 'create';
}

/** Classify only a failed review POST with a recognizable transient 5xx. */
export function isTransientReviewFailure({ code, stderr } = {}) {
  return Number(code) !== 0 && TRANSIENT_REVIEW_FAILURE_RE.test(String(stderr || ''));
}

function pullRequestReviewNumber(args, commandIndex) {
  let operationSeen = false;
  for (let index = commandIndex + 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') return args[index + 1] || '';
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && operationValueFlags.has(arg)) index += 1;
      continue;
    }
    if (!operationSeen) {
      operationSeen = true;
      continue;
    }
    return arg;
  }
  return '';
}

function pullRequestReviewBody(args, commandIndex, context) {
  const start = commandIndex + 1;
  const inline = prBodyOption(args, start, prBodyInlineFlags);
  if (inline) return inline.value;
  const bodyFile = prBodyOption(args, start, prBodyFileFlags);
  if (!bodyFile) return '';
  return bodyFilePath(bodyFile.value, context).body || '';
}

/**
 * Pin a PR review body to a host-private file and stamp the trusted revision.
 * The expected revision and PR number come from the action host environment;
 * malformed or missing values deliberately leave the model body untouched.
 */
export function materializePullRequestReviewBody(args, start, {
  reviewRevision,
  reviewPrNumber,
  cwd,
  allowedRoots = [],
} = {}) {
  const revision = normalizeBodyRevision(reviewRevision);
  const configuredPrNumber = String(reviewPrNumber ?? '').trim();
  if (!revision || !/^[1-9]\d*$/.test(configuredPrNumber) || !isPullRequestReviewArgs(args)) {
    return { args, body: undefined, cleanup: () => {} };
  }
  const commandIndex = commandIndexFor(args);
  const pullNumber = pullRequestReviewNumber(args, commandIndex);
  if (pullNumber !== configuredPrNumber) return { args, body: undefined, cleanup: () => {} };

  const inline = prBodyOption(args, start, prBodyInlineFlags);
  const bodyFile = inline ? null : prBodyOption(args, start, prBodyFileFlags);
  const option = inline || bodyFile;
  if (!option) return { args, body: undefined, cleanup: () => {} };
  let sourceBody = inline ? inline.value : '';
  if (bodyFile) {
    const source = bodyFilePath(bodyFile.value, { cwd: cwd || process.cwd(), allowedRoots });
    if (source.error) throw new Error(source.error);
    sourceBody = source.body;
  }
  const body = stampReviewInputRevision(sourceBody, revision);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-gh-review-'));
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    fs.rmSync(directory, { recursive: true, force: true });
  };
  try {
    fs.chmodSync(directory, 0o700);
    const bodyPath = path.join(directory, 'review.md');
    fs.writeFileSync(bodyPath, body, { flag: 'wx', mode: 0o600 });
    return {
      args: replacePullRequestReviewBodyOption(args, option, bodyPath),
      body,
      cleanup,
      bodyPath,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * Build the minimum idempotency key for a review retry.  Without a numeric PR,
 * exact body and full HEAD SHA, a transient retry could duplicate an unknown
 * review, so the caller must leave it one-shot.
 */
export function reviewRetryDetails(args, commandIndex, {
  cwd,
  workspaceRoot,
  scratchRoot,
  headSha,
  bodyOverride,
} = {}) {
  if (!isPullRequestReviewArgs(args)) return null;
  const pullNumber = pullRequestReviewNumber(args, commandIndex ?? commandIndexFor(args));
  const body = bodyOverride === undefined
    ? pullRequestReviewBody(args, commandIndex ?? commandIndexFor(args), {
      cwd: cwd || process.cwd(),
      allowedRoots: [realRoot(workspaceRoot || cwd), realRoot(scratchRoot)].filter(Boolean),
    })
    : bodyOverride;
  const normalizedHead = String(headSha || '').trim();
  if (!/^\d+$/.test(pullNumber) || !body || !/^[0-9a-f]{40}$/i.test(normalizedHead)) return null;
  return { pullNumber, body, headSha: normalizedHead };
}

/**
 * Identity of a review already posted in this bridge session.  PR #9705 got
 * the same body twice on one HEAD: a successful `gh pr review` prints nothing
 * without a TTY, so Codex read only the bridge error of a sibling command in
 * the same shell line and posted again.  Same PR, HEAD and body (compared like
 * the idempotency probe, trailing whitespace ignored) is the same review.
 */
export function postedReviewKey(details) {
  if (!details) return '';
  return JSON.stringify([details.pullNumber, details.headSha.toLowerCase(), details.body.trimEnd()]);
}

/*
 * HOST-SIDE PR BODY CAS.
 *
 * `scripts/gh-pr-body-check.mjs` runs inside the Codex sandbox with the
 * model's environment, so its `PR_BODY_EXPECTED_REVISION` check is only
 * advisory there: in run 36302768673 (PR #9959) Codex ran
 * `env -u PR_BODY_EXPECTED_REVISION ...` and `PR_BODY_EXPECTED_REVISION= ...`
 * and the body write went through. The bridge server is started by the
 * composite action before Codex, under `env -i`, with the expected revision
 * read from the workflow step environment; the model can neither see nor
 * change this process's environment. Every PR-body write that reaches the
 * bridge is therefore re-checked here against the current body.
 *
 * The digest MUST stay equal to `reviewInputRevisionFromBody` in
 * `scripts/ci/lib/review-input-revision.mjs` (schema `jq-newline`, the only
 * one that module emits). The bridge is copied into a scratch tree and cannot
 * import repository code; the parity is pinned by
 * `tests/codex-file-transport.test.ts`.
 */
const BODY_REVISION_RE = /^body:[0-9a-f]{64}$/;
const REVIEW_INPUT_MARKER_LINE_RE = /^[ \t]*<!--[ \t]*REVIEW_INPUT_REVISION:[^\r\n]*?(?:\r\n|\n|\r|\\r\\n|\\n|$)/gimu;

/** Mirror of `normalizeReviewInputRevision`. */
export function normalizeBodyRevision(value) {
  const revision = String(value ?? '').trim().toLowerCase();
  return BODY_REVISION_RE.test(revision) ? revision : '';
}

/** Stamp the trusted review revision after removing every model-supplied marker line. */
export function stampReviewInputRevision(body, expectedRevision) {
  const revision = normalizeBodyRevision(expectedRevision);
  if (!revision) return body;
  const withoutModelMarkers = String(body ?? '').replace(REVIEW_INPUT_MARKER_LINE_RE, '');
  return `<!-- REVIEW_INPUT_REVISION: ${revision} -->\n${withoutModelMarkers}`;
}

/** Mirror of `reviewInputRevisionFromPullRequest`: null body is GitHub's empty body. */
export function bodyRevisionFromPullRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('PR response is not an object');
  }
  if (!Object.hasOwn(value, 'body')) throw new Error('PR response has no body field');
  if (value.body !== null && typeof value.body !== 'string') {
    throw new TypeError('PR body is not a string or null');
  }
  const digest = createHash('sha256').update(`${value.body ?? ''}\n`, 'utf8').digest('hex');
  return `body:${digest}`;
}

/**
 * Parse the host-side CAS configuration. An empty revision means "no CAS"
 * (unchanged behavior); a non-empty revision must be valid and must come with
 * the PR number it belongs to, otherwise the bridge refuses to start.
 */
export function parseBodyCasConfig(rawRevision, rawPrNumber) {
  const raw = String(rawRevision ?? '').trim();
  if (!raw) return { config: null };
  const revision = normalizeBodyRevision(raw);
  if (!revision) return { error: 'PR body expected revision is malformed' };
  const prNumber = String(rawPrNumber ?? '').trim();
  if (!/^[1-9]\d*$/.test(prNumber)) return { error: 'PR body expected revision has no PR number' };
  return { config: { revision, prNumber } };
}

const issueBodyFlags = new Set(['--body', '-b', '--body-file', '-F']);

function hasBodyFlag(args, start, flags) {
  return args.slice(start).some((arg) => [...flags].some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
}

/**
 * Every PR-body write the bridge admits, with the PR selector it targets:
 * - `gh pr edit [<selector>] --body-file|-F <file>` (inline `--body` is
 *   already rejected by validatePrBodyArgs, but is still classified here);
 * - `gh issue edit <number> --body|-b|--body-file|-F ...`, since issues and
 *   PRs share numbers and the issue endpoint can rewrite a PR body;
 * - `gh api repos/<repo>/pulls/<n> --method PATCH ... --field body=@<file>`,
 *   the conditional PATCH used by the in-sandbox body gate.
 * Other API mutations (including PATCH on `issues/<n>`) are rejected by
 * apiMethodError before this point. Returns null for non-body-writes.
 */
export function prBodyWriteTarget(args, repository) {
  if (!Array.isArray(args)) return null;
  const commandIndex = commandIndexFor(args);
  const command = args[commandIndex];
  if (command === 'api') {
    if (!isConditionalPullRequestBodyPatch(args, commandIndex + 1, repository)) return null;
    const endpoint = pullRequestApiEndpoint(args, commandIndex + 1, repository);
    return { selector: endpoint.slice(`repos/${repository}/pulls/`.length) };
  }
  if (command !== 'pr' && command !== 'issue') return null;
  if (firstOperationArg(args, commandIndex + 1) !== 'edit') return null;
  const flags = command === 'pr' ? new Set([...prBodyFileFlags, ...prBodyInlineFlags]) : issueBodyFlags;
  if (!hasBodyFlag(args, commandIndex + 1, flags)) return null;
  return { selector: pullRequestReviewNumber(args, commandIndex) };
}

/**
 * Decide whether a request needs the host-side body CAS. `check` names the
 * PR whose current body must equal `config.revision`; `error` rejects the
 * request outright. A write to another PR keeps its previous behavior.
 */
export function bodyCasDecision(args, { repository, scopeKind, config } = {}) {
  if (!config || scopeKind !== 'site') return null;
  const target = prBodyWriteTarget(args, repository);
  if (!target) return null;
  const selector = String(target.selector || '');
  if (!selector) return { check: config.prNumber };
  const number = /^#?(\d+)$/.exec(selector)?.[1] || '';
  if (!number) {
    return { error: `PR body CAS requires a numeric PR selector, got ${selector}` };
  }
  return number === config.prNumber ? { check: number } : null;
}

function hasExplicitOption(args, name) {
  return args.some((arg) => arg === name || arg.startsWith(`${name}=`));
}

function isApiBodyFlag(arg) {
  if (apiBodyFlags.has(arg)) return true;
  return arg.startsWith('--input=')
    || arg.startsWith('--field=')
    || arg.startsWith('--raw-field=')
    || (arg.startsWith('-F') && arg.length > 2)
    || (arg.startsWith('-f') && arg.length > 2);
}

function pullRequestApiEndpoint(args, start, repository) {
  const endpoint = apiEndpoint(args, start);
  const prefix = `repos/${repository}/pulls/`;
  if (!endpoint.startsWith(prefix)) return '';
  const number = endpoint.slice(prefix.length);
  return /^\d+$/.test(number) ? endpoint : '';
}

/**
 * The body gate needs the REST ETag, but the fallback bridge otherwise keeps
 * `--include` and every API body mutation closed.  This exact read is safe:
 * it can only fetch metadata for the current repository's one PR endpoint.
 */
function isPullRequestBodyRead(args, start, repository) {
  const endpoint = pullRequestApiEndpoint(args, start, repository);
  if (!endpoint) return false;
  let endpointSeen = false;
  let includeSeen = false;
  for (let index = start; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === endpoint && !endpointSeen) {
      endpointSeen = true;
      continue;
    }
    if (arg === '--include' && !includeSeen) {
      includeSeen = true;
      continue;
    }
    return false;
  }
  return endpointSeen && includeSeen;
}

/**
 * The body gate is the sole caller allowed to use a conditional PR-body
 * PATCH. Keep this allow-list narrower than generic `gh api`: one current-PR
 * endpoint, explicit PATCH, one If-Match header and one body field loaded from
 * a validated workspace/scratch file. The bridge transports argv, not stdin.
 */
function isConditionalPullRequestBodyPatch(args, start, repository) {
  const endpoint = pullRequestApiEndpoint(args, start, repository);
  if (!endpoint) return false;
  let endpointSeen = false;
  let method = '';
  let explicitMethod = false;
  let ifMatchSeen = false;
  let bodyFieldSeen = false;
  for (let index = start; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === endpoint && !endpointSeen) {
      endpointSeen = true;
      continue;
    }
    if (arg === '--method' || arg === '-X') {
      if (explicitMethod || index + 1 >= args.length) return false;
      method = String(args[index + 1] || '').toUpperCase();
      explicitMethod = true;
      index += 1;
      continue;
    }
    if (arg.startsWith('--method=') || arg.startsWith('-X=')) {
      if (explicitMethod) return false;
      method = (arg.startsWith('--method=') ? arg.slice('--method='.length) : arg.slice(3)).toUpperCase();
      explicitMethod = true;
      continue;
    }
    if (arg === '--header' || arg === '-H') {
      if (ifMatchSeen || index + 1 >= args.length) return false;
      const header = String(args[index + 1] || '');
      if (!/^If-Match:\s*(?:W\/)?"[^"\r\n]+"$/iu.test(header)) return false;
      ifMatchSeen = true;
      index += 1;
      continue;
    }
    if (arg.startsWith('--header=') || arg.startsWith('-H=')) {
      if (ifMatchSeen) return false;
      const header = arg.startsWith('--header=') ? arg.slice('--header='.length) : arg.slice(3);
      if (!/^If-Match:\s*(?:W\/)?"[^"\r\n]+"$/iu.test(header)) return false;
      ifMatchSeen = true;
      continue;
    }
    if (arg === '--field' || arg === '-F') {
      if (bodyFieldSeen || index + 1 >= args.length || !/^body=@[^\r\n]+$/u.test(String(args[index + 1] || ''))) return false;
      bodyFieldSeen = true;
      index += 1;
      continue;
    }
    if (arg.startsWith('--field=') || arg.startsWith('-F=')) {
      if (bodyFieldSeen) return false;
      const value = arg.startsWith('--field=') ? arg.slice('--field='.length) : arg.slice(3);
      if (!/^body=@[^\r\n]+$/u.test(value)) return false;
      bodyFieldSeen = true;
      continue;
    }
    if (arg.startsWith('-F') && arg.length > 2) {
      if (bodyFieldSeen) return false;
      if (!/^body=@[^\r\n]+$/u.test(arg.slice(2))) return false;
      bodyFieldSeen = true;
      continue;
    }
    return false;
  }
  return endpointSeen && explicitMethod && method === 'PATCH' && ifMatchSeen && bodyFieldSeen;
}

function conditionalBodyFieldValue(args, start) {
  for (let index = start; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--field' || arg === '-F') return args[index + 1] || '';
    if (arg.startsWith('--field=')) return arg.slice('--field='.length);
    if (arg.startsWith('-F=')) return arg.slice(3);
    if (arg.startsWith('-F') && arg.length > 2) return arg.slice(2);
  }
  return '';
}

function conditionalBodyPatchError(args, start, context) {
  const value = conditionalBodyFieldValue(args, start);
  if (!value.startsWith('body=@')) return 'gh API conditional PR body field is not verifiable';
  const file = bodyFilePath(value.slice('body=@'.length), context);
  if (file.error) return file.error;
  const validation = validatePrBodyContract(file.body);
  return validation.ok ? '' : 'gh API conditional PR body contract is not satisfied';
}

function replaceConditionalBodyField(args, start, bodyPath) {
  const replaced = args.slice();
  const value = `body=@${bodyPath}`;
  for (let index = start; index < replaced.length; index += 1) {
    const arg = replaced[index];
    if (arg === '--field' || arg === '-F') {
      replaced[index + 1] = value;
      return replaced;
    }
    if (arg.startsWith('--field=')) {
      replaced[index] = `--field=${value}`;
      return replaced;
    }
    if (arg.startsWith('-F=')) {
      replaced[index] = `-F=${value}`;
      return replaced;
    }
    if (arg.startsWith('-F') && arg.length > 2) {
      replaced[index] = `-F${value}`;
      return replaced;
    }
  }
  throw new Error('gh API conditional PR body field is missing');
}

/**
 * Pin a validated PR body to a host-private file before spawning real gh.
 * The model can edit the workspace/scratch source after validation, so passing
 * its path directly would reintroduce a local TOCTOU. The temporary directory
 * is mode 0700 and the file 0600; only the host bridge and its child can read
 * it, and cleanup runs when the request completes.
 */
export function materializeConditionalBodyPatch(args, start, {
  repository,
  cwd,
  allowedRoots = [],
} = {}) {
  if (!isConditionalPullRequestBodyPatch(args, start, repository)) {
    throw new Error('gh API conditional PR body PATCH is not an allowed operation');
  }
  const value = conditionalBodyFieldValue(args, start);
  const source = bodyFilePath(value.slice('body=@'.length), { cwd: cwd || process.cwd(), allowedRoots });
  if (source.error) throw new Error(source.error);
  const validation = validatePrBodyContract(source.body);
  if (!validation.ok) throw new Error('gh API conditional PR body contract is not satisfied');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-gh-body-'));
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    fs.rmSync(directory, { recursive: true, force: true });
  };
  try {
    fs.chmodSync(directory, 0o700);
    const bodyPath = path.join(directory, 'body.md');
    fs.writeFileSync(bodyPath, source.body, { flag: 'wx', mode: 0o600 });
    return {
      args: replaceConditionalBodyField(args, start, bodyPath),
      cleanup,
      bodyPath,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function apiMethodError(args, start, repository) {
  if (isConditionalPullRequestBodyPatch(args, start, repository)) return '';
  let method = 'GET';
  let explicitMethod = false;
  let hasBody = false;
  for (let index = start; index < args.length; index += 1) {
    const arg = args[index];
    if (isApiBodyFlag(arg)) hasBody = true;
    let value = null;
    if (arg === '--method' || arg === '-X') {
      value = args[index + 1] || '';
      index += 1;
      explicitMethod = true;
    } else if (arg.startsWith('--method=')) {
      value = arg.slice('--method='.length);
      explicitMethod = true;
    } else if (arg.startsWith('-X=')) {
      value = arg.slice(3);
      explicitMethod = true;
    } else if (arg.startsWith('-X') && arg.length > 2) {
      value = arg.slice(2);
      explicitMethod = true;
    }
    if (value !== null) method = value.toUpperCase();
  }
  if (hasBody && (!explicitMethod || method !== 'GET')) {
    return 'gh api body flags require an explicit GET method in the Codex fallback bridge';
  }
  return method === 'GET' ? '' : 'gh api mutations are not permitted by the Codex fallback bridge';
}

function validateOperation(args, commandIndex, command, repository, allowedSubcommandMap = allowedSubcommands) {
  if (command === 'api') return apiMethodError(args, commandIndex + 1, repository);
  const operation = firstOperationArg(args, commandIndex + 1);
  if (!allowedSubcommandMap.get(command)?.has(operation)) {
    return `gh ${command} operation is not permitted by the Codex fallback bridge: ${operation || '<missing>'}`;
  }
  if (command === 'search' && ((!hasExplicitOption(args, '--repo') && !hasExplicitOption(args, '-R')) || !repository)) {
    return 'gh search requires an explicit current-repository --repo';
  }
  for (const arg of args.slice(commandIndex + 1)) {
    if (blockedMutationFlags.has(arg) || [...blockedMutationFlags].some((flag) => arg.startsWith(`${flag}=`))) {
      return `gh mutation flag is not permitted by the Codex fallback bridge: ${arg}`;
    }
  }
  return '';
}

function explicitRepositories(args) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    const option = optionValue(args, index, '--repo') || optionValue(args, index, '-R');
    if (!option) continue;
    values.push(option.value);
    index += option.consumed;
  }
  return values;
}

/** Select the host-side credential and command allow-list for one exact repo. */
export function resolveGhScope(args, {
  repository,
  host,
  siteToken,
  corpusToken = '',
  corpusRepository = CORPUS_REPOSITORY,
} = {}) {
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) return { error: 'invalid args' };
  const siteRepository = repositoryName(repository);
  const expectedCorpus = repositoryName(corpusRepository);
  const expectedHost = normalizedHost(host);
  if (!siteRepository || !expectedCorpus || expectedCorpus !== CORPUS_REPOSITORY || !expectedHost) {
    return { error: 'Codex GitHub bridge scope is missing its exact repository/host context' };
  }
  const repositories = explicitRepositories(args);
  if (repositories.some((value) => !repositoryName(value))) {
    return { error: 'gh --repo must name an exact owner/repository pair' };
  }
  const hasExplicitRepository = repositories.length > 0;
  const explicitRepository = repositories[0] || siteRepository;
  if (repositories.some((value) => value !== explicitRepository)) {
    return { error: 'gh --repo may not select multiple repositories in one request' };
  }
  // The current checkout is the host-side site scope even when the checkout
  // itself is the corpus: review/comment operations on the current PR use the
  // runner GITHUB_TOKEN and need the normal `pr` allow-list. The separate
  // corpus PAT is selected only when the model explicitly targets the corpus
  // with --repo, which is the write-routing boundary in the prompt.
  if (hasExplicitRepository && explicitRepository === expectedCorpus) {
    if (!corpusToken) return { error: 'Codex corpus bridge credential is unavailable' };
    return {
      kind: 'corpus',
      repository: expectedCorpus,
      token: corpusToken,
      allowedCommandSet: corpusAllowedCommands,
      allowedSubcommandMap: corpusAllowedSubcommands,
    };
  }
  if (explicitRepository === siteRepository) {
    if (!siteToken) return { error: 'Codex GitHub bridge site credential is unavailable' };
    return {
      kind: 'site',
      repository: siteRepository,
      token: siteToken,
      allowedCommandSet: allowedCommands,
      allowedSubcommandMap: allowedSubcommands,
    };
  }
  return { error: `gh --repo is restricted to ${siteRepository} or the exact corpus repository` };
}

function validateRepositoryAndHost(args, { repository, host } = {}) {
  const expectedRepository = repositoryName(repository);
  const expectedHost = normalizedHost(host);
  if (!expectedRepository || !expectedHost) return 'Codex GitHub bridge context is missing a valid repository/host';

  for (let index = 0; index < args.length; index += 1) {
    const repoOption = optionValue(args, index, '--repo') || optionValue(args, index, '-R');
    if (repoOption) {
      if (!repoOption.value || repoOption.value !== expectedRepository) {
        return `gh --repo is restricted to ${expectedRepository}`;
      }
      index += repoOption.consumed;
      continue;
    }
    const hostOption = optionValue(args, index, '--hostname');
    if (hostOption) {
      if (!hostOption.value || normalizedHost(hostOption.value) !== expectedHost) {
        return `gh --hostname is restricted to ${expectedHost}`;
      }
      index += hostOption.consumed;
    }
  }
  return '';
}

function positionalUrlError(args, commandIndex) {
  let operationSeen = false;
  for (let index = commandIndex + 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') {
      for (const positional of args.slice(index + 1)) {
        if (absoluteUrlPattern.test(positional)) {
          return 'gh positional URLs are not permitted by the Codex fallback bridge';
        }
      }
      return '';
    }
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && operationValueFlags.has(arg)) index += 1;
      continue;
    }
    if (!operationSeen) {
      operationSeen = true;
      continue;
    }
    if (absoluteUrlPattern.test(arg)) {
      return 'gh positional URLs are not permitted by the Codex fallback bridge';
    }
  }
  return '';
}

function validateApiEndpoint(args, commandIndex, repository) {
  const endpoint = apiEndpoint(args, commandIndex + 1);
  // Keep the historical validator contract for flag-only requests: gh itself
  // will reject a missing endpoint, but there is no remote target to broaden.
  if (!endpoint) return '';
  if (endpoint === '-' || endpoint.includes('://') || endpoint.startsWith('~')) {
    return 'gh api requires a relative endpoint for the current repository';
  }
  const pathPart = endpoint.split(/[?#]/, 1)[0];
  // Do not let encoded separators/dot segments become meaningful after gh or
  // an upstream URL parser decodes the request. Query encoding is harmless,
  // so only reject percent escapes in the endpoint path itself.
  if (pathPart.includes('%')) {
    return 'gh api endpoint must not contain percent-encoded path data';
  }
  if (pathPart.includes('\\') || pathPart.split('/').some((segment) => segment === '.' || segment === '..')) {
    return 'gh api endpoint must not contain dot segments or backslashes';
  }
  const normalized = pathPart.replace(/^\/+/, '');
  const match = /^repos\/([^/]+\/[^/?#]+)(?:[/?#]|$)/i.exec(normalized);
  if (!match || match[1] !== repository) {
    return 'gh api endpoint is restricted to the current repository';
  }
  return '';
}

function fileError(label, value, { cwd, allowedRoots }) {
  if (!value || value === '-') return `${label} must resolve to an existing workspace/scratch file`;
  const candidate = path.isAbsolute(value) ? value : path.resolve(cwd, value);
  const resolved = realRoot(candidate);
  let isFile = false;
  try { isFile = fs.statSync(resolved).isFile(); } catch { /* handled by the same safe error */ }
  const allowed = isFile && allowedRoots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
  return allowed ? '' : `${label} must resolve to an existing workspace/scratch file`;
}

function fieldFileError(value, context) {
  const marker = value.indexOf('=@');
  const candidate = marker >= 0 ? value.slice(marker + 2) : value.startsWith('@') ? value.slice(1) : '';
  return candidate ? fileError('gh field input', candidate, context) : '';
}

function fieldArgumentValue(arg) {
  for (const flag of fieldFlags) {
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
    if ((flag === '-F' || flag === '-f') && arg.startsWith(flag) && arg.length > flag.length) {
      return arg.slice(flag.length);
    }
  }
  return null;
}

function stripBodyNonContent(value) {
  return String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

function bodySection(value, header) {
  const match = header.exec(value);
  if (!match) return null;
  const rest = value.slice(match.index + match[0].length);
  const nextHeading = /\n(?=#{1,6}[ \t])/.exec(rest);
  return nextHeading ? rest.slice(0, nextHeading.index) : rest;
}

function bodyHasMeaningfulContent(value) {
  const clean = stripBodyNonContent(value);
  return clean.split('\n').some((line) => {
    const trimmed = line.trim();
    if (!trimmed || /^#{1,6}[ \t]/.test(trimmed)) return false;
    if (/^[-*+](?:[ \t]|$)/.test(trimmed)) return /^[-*+][ \t]+\S/.test(trimmed);
    return true;
  });
}

function bodyBullets(value) {
  return stripBodyNonContent(value)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[-*+][ \t]+\S/.test(line));
}

/** Validate the PR body contract without loading any repository code. */
export function validatePrBodyContract(body) {
  const value = String(body ?? '');
  const violations = [];
  const implemented = IMPLEMENTED_HEADER_RE.test(value);
  const nonImplemented = NON_IMPLEMENTED_HEADER_RE.test(value);
  if (!implemented) violations.push('missing ## Implementato');
  if (!nonImplemented) {
    violations.push(NON_IMPLEMENTED_ANY_HEADER_RE.test(value)
      ? 'missing (ancora) on ## Non implementato'
      : 'missing ## Non implementato (ancora)');
  }
  if (implemented && !bodyHasMeaningfulContent(bodySection(value, IMPLEMENTED_HEADER_RE) ?? '')) {
    violations.push('empty ## Implementato');
  }
  if (nonImplemented) {
    const section = bodySection(value, NON_IMPLEMENTED_HEADER_RE) ?? '';
    const bullets = bodyBullets(section);
    const hasNessuno = /\bnessun[oa]?\b/i.test(stripBodyNonContent(section));
    if (!hasNessuno && !bodyHasMeaningfulContent(section)) {
      violations.push('empty ## Non implementato (ancora)');
    }
    if (bullets.some((bullet) => CHAINED_PR_RE.test(bullet) && !CHAINED_PR_NUMBER_RE.test(bullet))) {
      violations.push('PR concatenata requires a #N');
    }
    if (bullets.some((bullet) => !BODY_STATE_RE.test(bullet))) {
      violations.push('every residual bullet requires a literal state');
    }
    if (bodyTopLevelBullets(section).some(decisionDeferralViolation)) {
      violations.push('decision deferrals require concrete Motivo and Prossimo passo');
    }
  }
  return { ok: violations.length === 0, violations };
}

function bodyFilePath(value, context) {
  if (!value || value === '-') return { error: 'gh PR body-file must name a readable workspace/scratch file' };
  const candidate = path.isAbsolute(value) ? value : path.resolve(context.cwd, value);
  const resolved = realRoot(candidate);
  let isFile = false;
  try { isFile = fs.statSync(resolved).isFile(); } catch { /* reported below */ }
  const allowed = isFile && context.allowedRoots.some(
    (root) => resolved === root || resolved.startsWith(`${root}${path.sep}`),
  );
  if (!allowed) return { error: 'gh PR body-file must resolve under workspace/scratch' };
  try {
    const body = fs.readFileSync(resolved);
    if (body.length > MAX_PR_BODY_BYTES) return { error: 'gh PR body-file exceeds its size limit' };
    return { body: body.toString('utf8'), resolved };
  } catch {
    return { error: 'gh PR body-file is not readable' };
  }
}

function prBodyOption(args, start, flags) {
  for (let index = start; index < args.length; index += 1) {
    const arg = args[index];
    for (const flag of flags) {
      if (arg === flag) return { flag, value: args[index + 1] || '', index, next: index + 1 };
      if (arg.startsWith(`${flag}=`)) return { flag, value: arg.slice(flag.length + 1), index, next: index };
    }
  }
  return null;
}

function replacePullRequestReviewBodyOption(args, option, bodyPath) {
  const replaced = args.slice();
  if (option.next === option.index) {
    replaced[option.index] = `--body-file=${bodyPath}`;
  } else {
    replaced[option.index] = '--body-file';
    replaced[option.index + 1] = bodyPath;
  }
  return replaced;
}

function validatePrBodyArgs(args, commandIndex, context) {
  const operation = firstOperationArg(args, commandIndex + 1);
  if (operation !== 'create' && operation !== 'edit') return '';
  const bodyFile = prBodyOption(args, commandIndex + 1, prBodyFileFlags);
  const bodyInline = prBodyOption(args, commandIndex + 1, prBodyInlineFlags);
  if (bodyInline) {
    return `gh pr ${operation} cannot use inline --body; use a validated --body-file`;
  }
  if (operation === 'create' && !bodyFile) {
    return 'gh pr create requires a validated --body-file';
  }
  if (!bodyFile) return '';
  const file = bodyFilePath(bodyFile.value, context);
  if (file.error) return file.error;
  const validation = validatePrBodyContract(file.body);
  return validation.ok ? '' : 'gh PR body contract is not satisfied';
}

function fileArgumentError(flag, value, context) {
  if (flag === '--template' && value && !value.startsWith('@')) return '';
  const candidate = flag === '--template' ? value?.slice(1) : value;
  return fileError(flag, candidate, context);
}

function responseFor(client, { code, stdout = '', stderr = '' }) {
  if (client.destroyed) return;
  const response = `${JSON.stringify({ code, stdout, stderr })}\n`;
  if (Buffer.byteLength(response) > MAX_RESPONSE_BYTES) {
    client.end(JSON.stringify({
      code: 1,
      stdout: '',
      stderr: 'Codex GitHub bridge response exceeded its output limit\n',
    }) + '\n');
    return;
  }
  client.end(response);
}

/** Validate model-supplied gh arguments before the host-side token bridge runs. */
export function validateGhArgs(args, {
  cwd,
  workspaceRoot,
  scratchRoot,
  repository = process.env.CODEX_GH_REPOSITORY,
  host = process.env.CODEX_GH_HOST,
  allowedCommandSet = allowedCommands,
  allowedSubcommandMap = allowedSubcommands,
} = {}) {
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) return 'invalid args';
  const allowedRoots = [realRoot(workspaceRoot || cwd), realRoot(scratchRoot)].filter(Boolean);
  const commandIndex = commandIndexFor(args);
  const command = args[commandIndex];
  if (blockedCommands.has(command) || !allowedCommandSet?.has(command)) {
    return `gh command is not permitted by the Codex fallback bridge: ${command || '<missing>'}`;
  }
  const scopeError = validateRepositoryAndHost(args, { repository, host });
  if (scopeError) return scopeError;
  const operationError = validateOperation(args, commandIndex, command, repository, allowedSubcommandMap);
  if (operationError) return operationError;
  const positionalUrlErrorMessage = positionalUrlError(args, commandIndex);
  if (positionalUrlErrorMessage) return positionalUrlErrorMessage;
  const context = { cwd: cwd || process.cwd(), allowedRoots };
  const bodyError = command === 'pr' ? validatePrBodyArgs(args, commandIndex, context) : '';
  if (bodyError) return bodyError;
  const conditionalBodyPatch = command === 'api'
    && isConditionalPullRequestBodyPatch(args, commandIndex + 1, repository);
  if (conditionalBodyPatch) {
    const conditionalBodyError = conditionalBodyPatchError(args, commandIndex + 1, context);
    if (conditionalBodyError) return conditionalBodyError;
  }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const allowedBodyRead = command === 'api'
      && isPullRequestBodyRead(args, commandIndex + 1, repository)
      && arg === '--include';
    if (!allowedBodyRead && (blockedFlags.has(arg) || [...blockedFlags].some((flag) => arg.startsWith(`${flag}=`)))) {
      return `gh flag is not permitted by the Codex fallback bridge: ${arg}`;
    }
    const fileFlag = [...fileFlags].find((flag) => arg === flag || arg.startsWith(`${flag}=`));
    if (fileFlag) {
      const value = arg === fileFlag ? args[index + 1] : arg.slice(fileFlag.length + 1);
      const error = fileArgumentError(fileFlag, value, context);
      if (error) return error;
      if (arg === fileFlag) index += 1;
    }
    if (fieldFlags.has(arg)) {
      const error = fieldFileError(args[index + 1] || '', context);
      if (error) return error;
      index += 1;
    } else {
      const value = fieldArgumentValue(arg);
      if (value !== null) {
        const error = fieldFileError(value, context);
        if (error) return error;
      }
    }
  }
  if (command === 'api') {
    if (blockedApiPath.test(args.slice(commandIndex + 1).join(' '))) {
      return 'gh api endpoint is not permitted by the Codex fallback bridge';
    }
    const endpointError = validateApiEndpoint(args, commandIndex, repository);
    if (endpointError) return endpointError;
  }
  if (command === 'run' && args.slice(commandIndex + 1).includes('download')) {
    return 'gh run download is not permitted by the Codex fallback bridge';
  }
  return '';
}

function main() {
  const socketPath = process.env.CODEX_GH_SOCKET;
  const siteToken = process.env.CODEX_GH_AUTH;
  const corpusToken = process.env.CODEX_GH_CORPUS_AUTH || '';
  const realGh = process.env.CODEX_REAL_GH;
  const sideEffectFile = process.env.CODEX_GH_SIDE_EFFECT_FILE || '';
  const cwd = process.env.CODEX_GH_CWD;
  const workspaceRoot = process.env.CODEX_GH_WORKSPACE || cwd;
  const scratchRoot = process.env.CODEX_GH_SCRATCH;
  const repository = repositoryName(process.env.CODEX_GH_REPOSITORY);
  const host = normalizedHost(process.env.CODEX_GH_HOST);
  const corpusRepository = process.env.CODEX_GH_CORPUS_REPOSITORY || CORPUS_REPOSITORY;
  const reviewInputRevision = normalizeBodyRevision(process.env.CODEX_GH_REVIEW_INPUT_REVISION);
  const reviewPrNumber = String(process.env.CODEX_GH_REVIEW_PR_NUMBER || '').trim();
  if (!socketPath || !siteToken || !realGh || !cwd || !workspaceRoot || !scratchRoot || !repository || !host
    || corpusRepository !== CORPUS_REPOSITORY) process.exit(2);
  // Read once at launch: the process environment is fixed by the action
  // before Codex starts, and no client request can change it.
  const bodyCas = parseBodyCasConfig(
    process.env.CODEX_GH_PR_BODY_EXPECTED_REVISION,
    process.env.CODEX_GH_PR_BODY_PR_NUMBER,
  );
  if (bodyCas.error) process.exit(2);
  const baseEnv = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || '/tmp',
    GH_HOST: host,
  };
  let activeConnections = 0;
  const children = new Set();
  const clients = new Set();
  const postedReviewKeys = new Set();
  // One `gh pr create` at a time per repository (see isPullRequestCreateArgs).
  const pullRequestCreatesInFlight = new Set();
  let shuttingDown = false;
  let shutdownFinalized = false;
  let shutdownTimer = null;
  let hardExitTimer = null;
  let exitStarted = false;
  const server = net.createServer({ allowHalfOpen: true }, (client) => {
    clients.add(client);
    client.once('close', () => clients.delete(client));
    if (activeConnections >= MAX_ACTIVE_CONNECTIONS) {
      responseFor(client, { code: 2, stderr: 'Codex GitHub bridge is busy; retry later\n' });
      return;
    }
    activeConnections += 1;
    let slotReleased = false;
    const releaseSlot = () => {
      if (slotReleased) return;
      slotReleased = true;
      activeConnections -= 1;
    };
    let request = '';
    let requestBytes = 0;
    let requestTooLarge = false;
    let child = null;
    let childExited = true;
    let childTimer = null;
    let childTerminationTimer = null;
    let terminationRequested = false;
    let responseSent = false;
    let timedOut = false;
    let cleanupExecution = () => {};
    let reviewProbeChild = null;
    let bodyCasProbeChild = null;
    const terminateChild = (reason) => {
      if (!child || childExited) return;
      if (reason === 'child-timeout' || reason === 'socket-timeout') timedOut = true;
      if (terminationRequested) return;
      terminationRequested = true;
      childTerminationTimer = requestChildTermination(child);
    };
    client.once('close', () => {
      if (child && !childExited) terminateChild('client-disconnected');
      if (reviewProbeChild && isChildRunning(reviewProbeChild)) requestChildTermination(reviewProbeChild);
      if (bodyCasProbeChild && isChildRunning(bodyCasProbeChild)) requestChildTermination(bodyCasProbeChild);
      if (childExited) releaseSlot();
    });
    const finish = (result) => {
      if (responseSent) return;
      responseSent = true;
      if (childTimer) clearTimeout(childTimer);
      if (childTerminationTimer) clearTimeout(childTerminationTimer);
      const cleanup = cleanupExecution;
      cleanupExecution = () => {};
      cleanup();
      if (childExited) releaseSlot();
      responseFor(client, result);
    };
    const timeoutClient = () => {
      timedOut = true;
      terminateChild('socket-timeout');
      client.destroy();
    };
    client.setTimeout(SOCKET_TIMEOUT_MS, timeoutClient);
    client.setEncoding('utf8');
    client.on('error', () => {});
    client.on('data', (chunk) => {
      if (requestTooLarge) return;
      requestBytes += Buffer.byteLength(chunk);
      if (requestBytes > MAX_REQUEST_BYTES) {
        requestTooLarge = true;
        client.destroy();
        return;
      }
      request += chunk;
    });
    /**
     * Read the current PR body with the host credential and compare it with
     * the revision configured at launch. Any unreadable or unexpected answer
     * rejects the write: the CAS fails closed.
     */
    const currentBodyRevisionError = (scope, prNumber) => new Promise((resolve) => {
      const probe = spawn(realGh, ['api', `repos/${scope.repository}/pulls/${prNumber}`], {
        cwd,
        env: {
          ...baseEnv,
          GH_TOKEN: scope.token,
          GH_REPO: scope.repository,
        },
      });
      bodyCasProbeChild = probe;
      children.add(probe);
      let output = '';
      let outputTooLarge = false;
      let settled = false;
      let probeTerminationTimer = null;
      const settle = (error) => {
        if (settled) return;
        settled = true;
        if (probeTerminationTimer) clearTimeout(probeTerminationTimer);
        if (bodyCasProbeChild === probe) bodyCasProbeChild = null;
        children.delete(probe);
        resolve(error);
        if (shuttingDown && children.size === 0) finalizeShutdown();
      };
      const probeTimeout = setTimeout(() => {
        if (isChildRunning(probe)) probeTerminationTimer = requestChildTermination(probe);
      }, 15_000);
      probe.stdout.setEncoding('utf8');
      probe.stdout.on('data', (chunk) => {
        const bytes = Buffer.from(chunk);
        const remaining = MAX_OUTPUT_BYTES - Buffer.byteLength(output);
        if (bytes.length > remaining) outputTooLarge = true;
        if (remaining > 0) output += bytes.subarray(0, remaining).toString('utf8');
      });
      probe.on('error', () => {
        clearTimeout(probeTimeout);
        settle(`PR body CAS: current body of PR #${prNumber} is not readable; write rejected`);
      });
      probe.on('close', (code) => {
        clearTimeout(probeTimeout);
        if (code !== 0 || outputTooLarge) {
          settle(`PR body CAS: current body of PR #${prNumber} is not readable (exit ${code ?? 'signal'}); write rejected`);
          return;
        }
        let current = '';
        try {
          current = bodyRevisionFromPullRequest(JSON.parse(output));
        } catch {
          settle(`PR body CAS: current body of PR #${prNumber} is not verifiable; write rejected`);
          return;
        }
        settle(current === bodyCas.config.revision
          ? ''
          : `PR body CAS: body of PR #${prNumber} changed since the trusted read (${bodyCas.config.revision} != ${current}); write rejected`);
      });
    });
    client.on('end', async () => {
      if (requestTooLarge) return;
      let args;
      let scope;
      try {
        args = JSON.parse(request);
        scope = resolveGhScope(args, {
          repository,
          host,
          siteToken,
          corpusToken,
          corpusRepository,
        });
        if (scope.error) throw new Error(scope.error);
        const validationError = validateGhArgs(args, {
          cwd,
          workspaceRoot,
          scratchRoot,
          repository: scope.repository,
          host,
          allowedCommandSet: scope.allowedCommandSet,
          allowedSubcommandMap: scope.allowedSubcommandMap,
        });
        if (validationError) throw new Error(validationError);
      } catch (error) {
        finish({ code: 2, stderr: `bridge request: ${error.message}\n` });
        return;
      }
      // Before the side-effect marker: a rejected CAS never reaches GitHub.
      // The expectation comes only from this process's launch environment;
      // an empty or missing revision on the client side cannot disable it.
      const bodyCasCheck = bodyCasDecision(args, {
        repository: scope.repository,
        scopeKind: scope.kind,
        config: bodyCas.config,
      });
      if (bodyCasCheck?.error) {
        finish({ code: 2, stderr: `bridge request: ${bodyCasCheck.error}\n` });
        return;
      }
      if (bodyCasCheck?.check) {
        const casError = await currentBodyRevisionError(scope, bodyCasCheck.check);
        if (casError) {
          finish({ code: 2, stderr: `bridge request: ${casError}\n` });
          return;
        }
        if (client.destroyed || shuttingDown) {
          finish({ code: 1, stderr: 'Codex GitHub bridge request abandoned before the body write\n' });
          return;
        }
      }
      const commandIndex = commandIndexFor(args);
      // Checked and taken with no await in between, so two requests cannot
      // both pass.  A sequential create after this one ends reaches GitHub,
      // which then refuses a duplicate head on its own.
      const createRepository = isPullRequestCreateArgs(args) ? scope.repository : '';
      if (createRepository && pullRequestCreatesInFlight.has(createRepository)) {
        finish({
          code: 1,
          stderr: `Codex GitHub bridge: a \`gh pr create\` for ${createRepository} is still running in this run; this one was not sent. `
            + 'Wait for the running command to finish, then read the PR with `gh pr list --head <branch> --state open`. '
            + 'Do not run `gh pr create` again.\n',
        });
        return;
      }
      if (createRepository) pullRequestCreatesInFlight.add(createRepository);
      const releaseCreate = () => {
        if (createRepository) pullRequestCreatesInFlight.delete(createRepository);
      };
      if (isMutatingGhArgs(args)) markSideEffect(sideEffectFile);
      let executionArgs = args;
      let reviewBodyOverride;
      if (scope.kind === 'site' && isPullRequestReviewArgs(args)) {
        try {
          const materialized = materializePullRequestReviewBody(args, commandIndex + 1, {
            reviewRevision: reviewInputRevision,
            reviewPrNumber,
            cwd,
            allowedRoots: [realRoot(workspaceRoot), realRoot(scratchRoot)].filter(Boolean),
          });
          executionArgs = materialized.args;
          reviewBodyOverride = materialized.body;
          cleanupExecution = materialized.cleanup;
        } catch (error) {
          releaseCreate();
          finish({ code: 2, stderr: `bridge request: ${error.message}\n` });
          return;
        }
      }
      if (isConditionalPullRequestBodyPatch(args, commandIndex + 1, scope.repository)) {
        try {
          const materialized = materializeConditionalBodyPatch(args, commandIndex + 1, {
            repository: scope.repository,
            cwd,
            allowedRoots: [realRoot(workspaceRoot), realRoot(scratchRoot)].filter(Boolean),
          });
          executionArgs = materialized.args;
          cleanupExecution = materialized.cleanup;
        } catch (error) {
          releaseCreate();
          finish({ code: 2, stderr: `bridge request: ${error.message}\n` });
          return;
        }
      }
      client.setTimeout(RESPONSE_TIMEOUT_MS, timeoutClient);
      const reviewDetails = reviewRetryDetails(executionArgs, commandIndex, {
        cwd,
        workspaceRoot,
        scratchRoot,
        headSha: process.env.HEAD_SHA,
        bodyOverride: reviewBodyOverride,
      });
      const reviewKey = postedReviewKey(reviewDetails);
      if (reviewKey && postedReviewKeys.has(reviewKey)) {
        finish({
          code: 0,
          stdout: '',
          stderr: `Codex GitHub bridge: this exact review is already posted on PR #${reviewDetails.pullNumber} for HEAD ${reviewDetails.headSha}; it was not posted again.\n`,
        });
        return;
      }
      const reviewPosted = (result) => {
        if (reviewKey) postedReviewKeys.add(reviewKey);
        const target = reviewDetails ? ` on PR #${reviewDetails.pullNumber}` : '';
        return {
          ...result,
          stderr: `${result.stderr || ''}Codex GitHub bridge: review posted${target}. Do not post it again.\n`,
        };
      };
      let reviewAttempt = 0;

      const reviewWasPersisted = (details) => new Promise((resolve) => {
        const probeArgs = [
          'api',
          `repos/${scope.repository}/pulls/${details.pullNumber}/reviews`,
          '--method', 'GET',
          '--paginate',
          '--slurp',
        ];
        const probe = spawn(realGh, probeArgs, {
          cwd,
          env: {
            ...baseEnv,
            GH_TOKEN: scope.token,
            GH_REPO: scope.repository,
          },
        });
        reviewProbeChild = probe;
        children.add(probe);
        let output = '';
        let outputTooLarge = false;
        let settled = false;
        let probeTerminationTimer = null;
        const finishProbe = (found) => {
          if (settled) return;
          settled = true;
          if (probeTerminationTimer) clearTimeout(probeTerminationTimer);
          if (reviewProbeChild === probe) reviewProbeChild = null;
          children.delete(probe);
          resolve(found);
          if (shuttingDown && children.size === 0) finalizeShutdown();
        };
        const probeTimeout = setTimeout(() => {
          if (isChildRunning(probe)) probeTerminationTimer = requestChildTermination(probe);
        }, 15_000);
        probe.stdout.setEncoding('utf8');
        probe.stdout.on('data', (chunk) => {
          const bytes = Buffer.from(chunk);
          const remaining = MAX_OUTPUT_BYTES - Buffer.byteLength(output);
          if (remaining <= 0) {
            outputTooLarge = true;
            return;
          }
          if (bytes.length > remaining) outputTooLarge = true;
          output += bytes.subarray(0, remaining).toString('utf8');
        });
        probe.on('error', () => {
          clearTimeout(probeTimeout);
          finishProbe(false);
        });
        probe.on('close', (code) => {
          clearTimeout(probeTimeout);
          if (code !== 0 || outputTooLarge) {
            finishProbe(false);
            return;
          }
          try {
            const pages = JSON.parse(output);
            const reviews = Array.isArray(pages)
              ? pages.flatMap((page) => Array.isArray(page) ? page : [page])
              : [];
            const found = reviews.some((review) => review
              && review.commit_id === details.headSha
              && typeof review.body === 'string'
              && review.body.trimEnd() === details.body.trimEnd());
            finishProbe(found);
          } catch {
            finishProbe(false);
          }
        });
      });

      const launch = () => {
        reviewAttempt += 1;
        terminationRequested = false;
        childTerminationTimer = null;
        child = spawn(realGh, executionArgs, {
          cwd,
          env: {
            ...baseEnv,
            GH_TOKEN: scope.token,
            GH_REPO: scope.repository,
          },
        });
        childExited = false;
        children.add(child);
        childTimer = setTimeout(() => terminateChild('child-timeout'), CHILD_TIMEOUT_MS);
        let stdout = '';
        let stderr = '';
        let outputTooLarge = false;
        const append = (current, chunk) => {
          const bytes = Buffer.from(chunk);
          const remaining = MAX_OUTPUT_BYTES - Buffer.byteLength(current);
          if (remaining <= 0) {
            outputTooLarge = true;
            return current;
          }
          if (bytes.length > remaining) outputTooLarge = true;
          return current + bytes.subarray(0, remaining).toString('utf8');
        };
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          stdout = append(stdout, chunk);
          if (outputTooLarge) terminateChild('output-limit');
        });
        child.stderr.on('data', (chunk) => {
          stderr = append(stderr, chunk);
          if (outputTooLarge) terminateChild('output-limit');
        });
        child.on('error', (error) => {
          childExited = true;
          children.delete(child);
          releaseCreate();
          finish({ code: 1, stdout, stderr: `${stderr}${error.message}\n` });
          if (shuttingDown && children.size === 0) finalizeShutdown();
        });
        child.on('close', async (code) => {
          childExited = true;
          children.delete(child);
          releaseCreate();
          if (childTimer) clearTimeout(childTimer);
          childTimer = null;
          if (childTerminationTimer) clearTimeout(childTerminationTimer);
          childTerminationTimer = null;
          const resultCode = timedOut || outputTooLarge ? 1 : code ?? 1;
          const detail = timedOut
            ? `${stderr}Codex GitHub bridge child timed out\n`
            : outputTooLarge ? `${stderr}Codex GitHub bridge output exceeded its limit\n` : stderr;
          const result = { code: resultCode, stdout, stderr: detail };
          if (reviewDetails
            && isTransientReviewFailure(result)
            && reviewAttempt < MAX_REVIEW_ATTEMPTS
            && !responseSent
            && !client.destroyed
            && !shuttingDown) {
            if (await reviewWasPersisted(reviewDetails)) {
              finish(reviewPosted({
                code: 0,
                stdout,
                stderr: `${detail}Codex GitHub bridge confirmed the review after a transient response.\n`,
              }));
              return;
            }
            const delay = REVIEW_RETRY_DELAYS_MS[reviewAttempt - 1] || REVIEW_RETRY_DELAYS_MS.at(-1);
            setTimeout(() => {
              if (!responseSent && !client.destroyed && !shuttingDown) launch();
              else finish(result);
            }, delay);
            return;
          }
          finish(result.code === 0 && isPullRequestReviewArgs(args) ? reviewPosted(result) : result);
          if (shuttingDown && children.size === 0) finalizeShutdown();
        });
      };

      launch();
    });
  });
  server.maxConnections = MAX_ACTIVE_CONNECTIONS;
  server.listen(socketPath);
  const exitProcess = (code) => {
    if (exitStarted) return;
    exitStarted = true;
    if (hardExitTimer) clearTimeout(hardExitTimer);
    process.exit(code);
  };
  function finalizeShutdown() {
    if (shutdownFinalized) return;
    shutdownFinalized = true;
    if (shutdownTimer) clearTimeout(shutdownTimer);
    hardExitTimer = setTimeout(() => exitProcess(1), 500);
    hardExitTimer.unref?.();
    if (server.listening) server.close(() => exitProcess(0));
    else exitProcess(0);
  }
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const client of clients) client.destroy();
    for (const child of children) {
      if (isChildRunning(child)) requestChildTermination(child);
    }
    shutdownTimer = setTimeout(() => {
      for (const child of children) {
        if (isChildRunning(child)) child.kill('SIGKILL');
      }
      finalizeShutdown();
    }, SHUTDOWN_TIMEOUT_MS);
    if (children.size === 0) finalizeShutdown();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url) main();
