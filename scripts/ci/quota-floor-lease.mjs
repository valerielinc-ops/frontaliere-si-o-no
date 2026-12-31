#!/usr/bin/env node
/**
 * Shared, zero-provider coordination for the repair/issue-fix quota floor.
 *
 * GitHub Actions has no cross-workflow step mutex.  A dedicated PR thread is
 * therefore used as a small ledger: a comment reserves one slot, deleting
 * that exact comment releases it, and an expiry makes a crashed run recoverable.
 * The parser is deliberately strict.  A ledger that cannot be read or parsed
 * is not an empty ledger; callers must stop before starting a provider.
 *
 * GitHub refuses new comments past 2500 per thread, and a crashed run or a
 * reservation reused by another run never deletes its own comment. Acquisition
 * therefore first removes a bounded batch of dead markers when the ledger that
 * this process just read is over QUOTA_FLOOR_CLEANUP_THRESHOLD.
 */
import { execFileSync } from 'node:child_process';

/** @typedef {(args: string[]) => any} QuotaFloorCommand */
/** @typedef {(args: string[]) => any} QuotaFloorJsonReader */

export const QUOTA_FLOOR_LEDGER_ISSUE = '12604';
export const QUOTA_FLOOR_LEASE_TTL_SEC = 6 * 60 * 60;
// The identity that writes the reservations. Markers from anyone else stay.
export const QUOTA_FLOOR_LEDGER_AUTHOR = 'frontaliere-automation[bot]';
export const QUOTA_FLOOR_CLEANUP_THRESHOLD = 1_500;
export const QUOTA_FLOOR_CLEANUP_MAX_DELETES = 100;
// The drainer job lasts at most 6 minutes, setup included.
export const QUOTA_FLOOR_CLEANUP_MAX_MS = 45_000;
// Clock-skew margin: a lease that expired a moment ago is still kept.
export const QUOTA_FLOOR_CLEANUP_GRACE_SEC = 60 * 60;
export const QUOTA_FLOOR_LEASE_KINDS = Object.freeze(['repair', 'issue-fix']);

const LEASE_PREFIX = '<!-- QUOTA_FLOOR_LEASE';
const RELEASE_PREFIX = '<!-- QUOTA_FLOOR_RELEASE';
const LEASE_RE = /^<!--\s*QUOTA_FLOOR_LEASE\s+v1\s+kind=(repair|issue-fix)\s+subject=([A-Za-z0-9._:/#-]+)\s+owner=([A-Za-z0-9._:/#-]+)\s+expires=(\d+)\s*-->$/;
const RELEASE_RE = /^<!--\s*QUOTA_FLOOR_RELEASE\s+v1\s+owner=([A-Za-z0-9._:/#-]+)\s*-->$/;

function token(value, name) {
  const text = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/#-]*$/.test(text)) {
    throw new Error(`${name} must be a non-empty safe token`);
  }
  return text;
}

function positiveInteger(value, name) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return number;
}

function flattenComments(raw) {
  if (!Array.isArray(raw)) return null;
  const comments = raw.flat(Infinity);
  return comments.every((comment) => comment && typeof comment === 'object' && !Array.isArray(comment))
    ? comments
    : null;
}

/**
 * Ledgers over the threshold, as read by this process, waiting for the cleanup
 * that precedes the next acquisition. The outcome replaces the snapshot, so a
 * process runs one batch at most and a failed cleanup keeps blocking it.
 * @type {Map<string, {comments?: any[], nowSec?: number, result?: any}>}
 */
const pendingCleanups = new Map();

/** @param {string[]} args */
function defaultRunJson(args) {
  const output = execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(output);
}

/** @param {string[]} args */
function defaultRunCommand(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** @param {{repo?: string, ledgerIssue?: string, body?: string}} options */
function quotaFloorCommentArgs({ repo, ledgerIssue = QUOTA_FLOOR_LEDGER_ISSUE, body } = {}) {
  return [
    'api',
    '--method',
    'POST',
    `repos/${token(repo, 'repo')}/issues/${token(ledgerIssue, 'ledgerIssue')}/comments`,
    '--raw-field',
    `body=${String(body ?? '')}`,
  ];
}

/**
 * @param {{repo?: string, ledgerIssue?: string}} [options]
 * @returns {string[]}
 */
export function quotaFloorLedgerArgs({ repo, ledgerIssue = QUOTA_FLOOR_LEDGER_ISSUE } = {}) {
  return ['api', `repos/${token(repo, 'repo')}/issues/${token(ledgerIssue, 'ledgerIssue')}/comments`, '--paginate', '--slurp'];
}

/**
 * @param {{kind?: string, subject?: string, owner?: string, expiresAt?: number}} [options]
 * @returns {string}
 */
export function quotaFloorLeaseMarker({ kind, subject, owner, expiresAt } = {}) {
  const normalizedKind = token(kind, 'kind');
  if (!QUOTA_FLOOR_LEASE_KINDS.includes(normalizedKind)) {
    throw new Error(`unsupported quota floor lease kind: ${normalizedKind}`);
  }
  return `<!-- QUOTA_FLOOR_LEASE v1 kind=${normalizedKind} subject=${token(subject, 'subject')} owner=${token(owner, 'owner')} expires=${positiveInteger(expiresAt, 'expiresAt')} -->`;
}

/** @param {string} owner */
export function quotaFloorReleaseMarker(owner) {
  return `<!-- QUOTA_FLOOR_RELEASE v1 owner=${token(owner, 'owner')} -->`;
}

/**
 * @param {{kind?: string, subject?: string, runId?: string, attempt?: string}} [options]
 * @returns {string}
 */
export function quotaFloorLeaseOwner({ kind, subject, runId = 'manual', attempt = '0' } = {}) {
  return `${token(kind, 'kind')}:${token(subject, 'subject')}:${token(runId, 'runId')}:${token(attempt, 'attempt')}`;
}

/**
 * @param {number} [nowSec]
 * @param {number} [ttlSec]
 * @returns {number}
 */
export function quotaFloorLeaseExpiry(nowSec = Math.floor(Date.now() / 1000), ttlSec = QUOTA_FLOOR_LEASE_TTL_SEC) {
  return positiveInteger(nowSec, 'nowSec') + positiveInteger(ttlSec, 'ttlSec');
}

/**
 * Parse the comment ledger. Expired leases are intentionally returned in
 * `leases` for audit, but only unexpired/unreleased entries are `activeLeases`.
 * @param {any} raw
 * @param {{nowSec?: number}} [options]
 */
export function parseQuotaFloorLedger(raw, { nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const comments = flattenComments(raw);
  if (!comments) return { ok: false, reason: 'quota floor ledger malformed', leases: [], activeLeases: [] };
  const now = Number(nowSec);
  if (!Number.isSafeInteger(now) || now <= 0) {
    return { ok: false, reason: 'quota floor clock malformed', leases: [], activeLeases: [] };
  }

  const released = new Set();
  const releases = [];
  const byOwner = new Map();
  let malformed = false;
  for (const comment of comments) {
    const body = String(comment.body || '').trim();
    if (body.startsWith(LEASE_PREFIX)) {
      const match = LEASE_RE.exec(body);
      if (!match) {
        malformed = true;
        continue;
      }
      const [, kind, subject, owner, expires] = match;
      const expiresAt = Number(expires);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0 || byOwner.has(owner)) {
        malformed = true;
        continue;
      }
      byOwner.set(owner, {
        kind,
        subject,
        owner,
        expiresAt,
        released: released.has(owner),
        commentId: comment.id ?? null,
      });
      continue;
    }
    if (body.startsWith(RELEASE_PREFIX)) {
      const match = RELEASE_RE.exec(body);
      if (!match) {
        malformed = true;
        continue;
      }
      const owner = match[1];
      released.add(owner);
      releases.push({ owner, commentId: comment.id ?? null });
      const current = byOwner.get(owner);
      if (current) current.released = true;
    }
  }

  const leases = [...byOwner.values()];
  const activeLeases = leases.filter((lease) => !lease.released && lease.expiresAt > now);
  if (malformed) {
    return { ok: false, reason: 'quota floor ledger contains an invalid marker', leases, activeLeases: [] };
  }
  return {
    ok: true,
    leases,
    releases,
    activeLeases,
    activeCounts: {
      repair: activeLeases.filter((lease) => lease.kind === 'repair').length,
      'issue-fix': activeLeases.filter((lease) => lease.kind === 'issue-fix').length,
    },
  };
}

/**
 * Read every comment. A concurrent cleanup deletes old comments and shifts the
 * later pages back, so a multi-page read can skip a recent one. Reading the
 * recent window again closes that gap: cleanup never deletes expired leases
 * that are young enough to be in it.
 * @param {{repo: string, ledgerIssue: string, nowSec: number, runJson: QuotaFloorJsonReader}} options
 */
function readLedgerComments({ repo, ledgerIssue, nowSec, runJson }) {
  const args = quotaFloorLedgerArgs({ repo, ledgerIssue });
  const raw = runJson(args);
  const comments = flattenComments(raw);
  if (!comments || raw.filter(Array.isArray).length < 2) return comments;

  const since = new Date((nowSec - QUOTA_FLOOR_LEASE_TTL_SEC - QUOTA_FLOOR_CLEANUP_GRACE_SEC) * 1000).toISOString();
  const recent = flattenComments(runJson(args.map((arg, index) =>
    (index === 1 ? `${arg}?per_page=100&since=${since}` : arg))));
  if (!recent) return null;
  const seen = new Set(comments.map((comment) => comment.id));
  return [...comments, ...recent.filter((comment) => !seen.has(comment.id))];
}

/**
 * @param {{repo?: string, ledgerIssue?: string, nowSec?: number, runJson?: QuotaFloorJsonReader}} [options]
 */
export function readQuotaFloorLedger({ repo, ledgerIssue = QUOTA_FLOOR_LEDGER_ISSUE, nowSec = Math.floor(Date.now() / 1000), runJson = defaultRunJson } = {}) {
  if (!repo) return { ok: false, reason: 'quota floor repository missing', leases: [], activeLeases: [] };
  try {
    const comments = readLedgerComments({ repo, ledgerIssue, nowSec, runJson });
    const ledger = parseQuotaFloorLedger(comments, { nowSec });
    const key = `${repo}#${ledgerIssue}`;
    if (ledger.ok && comments && comments.length > QUOTA_FLOOR_CLEANUP_THRESHOLD) {
      pendingCleanups.set(key, { comments, nowSec });
    } else {
      pendingCleanups.delete(key);
    }
    return { ...ledger, ledgerIssue: String(ledgerIssue) };
  } catch (error) {
    return {
      ok: false,
      reason: `quota floor ledger unavailable: ${error?.message || String(error)}`,
      leases: [],
      activeLeases: [],
    };
  }
}

/**
 * @param {any} ledger
 * @param {{kind?: string, subject?: string}} [options]
 */
export function quotaFloorLeaseForSubject(ledger, { kind, subject } = {}) {
  const wantedKind = String(kind || '');
  const wantedSubject = String(subject || '');
  return (ledger?.activeLeases || []).filter((lease) =>
    lease.kind === wantedKind && lease.subject === wantedSubject);
}

/**
 * Decide whether a caller may use the shared floor ledger.  An existing lease
 * for the same subject is reusable: this is what connects drainer promotion to
 * the issue-fix preflight without minting a second reservation.
 * @param {any} ledger
 * @param {{kind?: string, subject?: string, fairnessHold?: boolean}} [options]
 */
export function quotaFloorLeaseDecision(ledger, { kind, subject, fairnessHold = false } = {}) {
  if (!ledger || ledger.ok !== true || !Array.isArray(ledger.activeLeases)) {
    return { admit: false, reason: 'quota floor telemetry unavailable', existing: null };
  }
  if (fairnessHold && kind === 'repair') {
    return { admit: false, reason: 'quota floor held for peer fairness', existing: null };
  }
  const matches = quotaFloorLeaseForSubject(ledger, { kind, subject });
  if (matches.length > 1) {
    return { admit: false, reason: 'multiple active quota floor leases for subject', existing: null };
  }
  return matches.length === 1
    ? { admit: true, reason: 'existing subject lease reused', existing: matches[0] }
    : { admit: true, reason: 'new quota floor lease required', existing: null };
}

/**
 * Dead markers of this ledger, oldest first: leases expired past the grace
 * period or released, and releases whose lease is gone. A release stays while
 * its lease is listed, because removing it first would reactivate the lease.
 * @param {any} raw
 * @param {{nowSec?: number}} [options]
 * @returns {number[] | null} comment ids, or null when the ledger is unreadable
 */
export function quotaFloorCleanupCandidates(raw, { nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const ledger = parseQuotaFloorLedger(raw, { nowSec });
  if (!ledger.ok) return null;
  const own = new Set(flattenComments(raw)
    .filter((comment) => comment.user?.type === 'Bot' && comment.user.login === QUOTA_FLOOR_LEDGER_AUTHOR)
    .map((comment) => comment.id));
  const leaseOwners = new Set(ledger.leases.map((lease) => lease.owner));
  return [
    ...ledger.leases.filter((lease) =>
      lease.released || lease.expiresAt + QUOTA_FLOOR_CLEANUP_GRACE_SEC <= nowSec),
    ...ledger.releases.filter((release) => !leaseOwners.has(release.owner)),
  ]
    .map((marker) => marker.commentId)
    .filter((id) => Number.isSafeInteger(id) && id > 0 && own.has(id))
    .sort((a, b) => a - b);
}

/**
 * Delete one bounded batch of dead markers. Running out of time or candidates
 * is a normal end; any refusal other than "already deleted" is a failure.
 * @param {{repo?: string, comments?: any, nowSec?: number, maxDeletes?: number, maxMs?: number, clockMs?: () => number, runCommand?: QuotaFloorCommand}} [options]
 */
export function cleanupQuotaFloorLedger({
  repo,
  comments,
  nowSec,
  maxDeletes = QUOTA_FLOOR_CLEANUP_MAX_DELETES,
  maxMs = QUOTA_FLOOR_CLEANUP_MAX_MS,
  clockMs = Date.now,
  runCommand = defaultRunCommand,
} = {}) {
  let deleted = 0;
  let alreadyGone = 0;
  try {
    const candidates = quotaFloorCleanupCandidates(comments, { nowSec });
    if (!candidates) throw new Error('ledger malformed');
    const deadline = clockMs() + maxMs;
    for (const id of candidates.slice(0, maxDeletes)) {
      if (clockMs() >= deadline) break;
      try {
        runCommand(['api', '--method', 'DELETE', `repos/${token(repo, 'repo')}/issues/comments/${id}`]);
        deleted += 1;
      } catch (error) {
        if (!/\bHTTP 404\b/.test(error?.message || String(error))) throw error;
        alreadyGone += 1;
      }
    }
    return { ok: true, deleted, alreadyGone, remaining: candidates.length - deleted - alreadyGone };
  } catch (error) {
    return {
      ok: false,
      deleted,
      alreadyGone,
      reason: `quota floor ledger cleanup failed: ${error?.message || String(error)}`,
    };
  }
}

/** @param {{repo?: string, ledgerIssue: string, runCommand: QuotaFloorCommand}} options */
function runPendingCleanup({ repo, ledgerIssue, runCommand }) {
  const pending = pendingCleanups.get(`${repo}#${ledgerIssue}`);
  if (!pending) return { ok: true };
  if (!pending.result) {
    const { comments, nowSec } = pending;
    const result = cleanupQuotaFloorLedger({ repo, comments, nowSec, runCommand });
    pendingCleanups.set(`${repo}#${ledgerIssue}`, { result });
    console.log(result.ok
      ? `quota floor ledger cleanup: ${comments.length} comments read, ${result.deleted} deleted, ${result.alreadyGone} already gone, ${result.remaining} dead markers left.`
      : `::warning::${String(result.reason).replace(/[\r\n]+/gu, ' ')} (${result.deleted} deleted before the error).`);
    return result;
  }
  return pending.result;
}

/**
 * @param {{repo?: string, ledgerIssue?: string, kind?: string, subject?: string, owner?: string, expiresAt?: number, runCommand?: QuotaFloorCommand}} [options]
 */
export function acquireQuotaFloorLease({ repo, ledgerIssue = QUOTA_FLOOR_LEDGER_ISSUE, kind, subject, owner, expiresAt, runCommand = defaultRunCommand } = {}) {
  const marker = quotaFloorLeaseMarker({ kind, subject, owner, expiresAt });
  const cleanup = runPendingCleanup({ repo, ledgerIssue, runCommand });
  if (!cleanup.ok) return { ok: false, reason: `quota floor lease acquisition failed: ${cleanup.reason}` };
  try {
    const raw = runCommand(quotaFloorCommentArgs({ repo, ledgerIssue, body: marker }));
    const response = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const commentId = positiveInteger(response?.id, 'commentId');
    return {
      ok: true,
      marker,
      commentId,
      owner: token(owner, 'owner'),
      subject: token(subject, 'subject'),
    };
  } catch (error) {
    return { ok: false, reason: `quota floor lease acquisition failed: ${error?.message || String(error)}` };
  }
}

/**
 * @param {{repo?: string, owner?: string, commentId?: number, runCommand?: QuotaFloorCommand}} [options]
 */
export function releaseQuotaFloorLease({ repo, owner, commentId, runCommand = defaultRunCommand } = {}) {
  try {
    const normalizedOwner = token(owner, 'owner');
    const normalizedCommentId = positiveInteger(commentId, 'commentId');
    runCommand([
      'api', '--method', 'DELETE',
      `repos/${token(repo, 'repo')}/issues/comments/${normalizedCommentId}`,
    ]);
    return { ok: true, commentId: normalizedCommentId, owner: normalizedOwner };
  } catch (error) {
    return { ok: false, reason: `quota floor lease release failed: ${error?.message || String(error)}` };
  }
}

/**
 * Fairness is pure so peer reservation cannot drift between the drainer and tests.
 * @param {{nowHour?: number, reservedHours?: string, peerQueue?: number, peerQueueMin?: number}} [options]
 */
export function quotaFloorFairnessDecision({ nowHour, reservedHours = '', peerQueue, peerQueueMin = 10 } = {}) {
  const hour = Number(nowHour);
  const queue = peerQueue === null || peerQueue === undefined || peerQueue === '' ? NaN : Number(peerQueue);
  const minimum = peerQueueMin === null || peerQueueMin === undefined || peerQueueMin === '' ? NaN : Number(peerQueueMin);
  const rawHours = String(reservedHours ?? '').trim();
  const hourTokens = rawHours ? rawHours.split(',').map((value) => value.trim()) : [];
  const hours = hourTokens.map((value) => Number(value));
  if (!Number.isInteger(hour) || hour < 0 || hour > 23
    || !Number.isSafeInteger(queue) || queue < 0
    || !Number.isSafeInteger(minimum) || minimum < 1
    || hourTokens.some((value, index) => !/^\d+$/.test(value)
      || !Number.isSafeInteger(hours[index]) || hours[index] < 0 || hours[index] > 23)) {
    return { ok: false, hold: true, reason: 'fairness telemetry malformed' };
  }
  const hold = hours.includes(hour) && queue >= minimum;
  return {
    ok: true,
    hold,
    reason: hold ? `peer queue ${queue} reaches fairness floor ${minimum}` : 'peer fairness window not active',
    hour,
    peerQueue: queue,
    peerQueueMin: minimum,
  };
}
