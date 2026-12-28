import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  emptyRewriteStats,
  REJECTION_MEMORY_SCHEMA_VERSION,
  THROUGHPUT_SCHEMA_VERSION,
} from './event-description-empty-shard.mjs';

import {
  EVENT_DESCRIPTION_CACHE_SCHEMA_VERSION,
  EVENT_DESCRIPTION_POLICY_VERSION,
  EVENT_DESCRIPTION_PROMPT_VERSION,
  applyDescriptionRewrite,
  isValidRewriteCacheEntry,
  isValidSourceDescriptionHash,
  rewriteCacheKey,
  sourceDescriptionHash,
} from './event-description-policy.mjs';

export const MAX_REJECTION_RUNS = 3;
export const REJECTION_WAIT_BASE_MS = 60 * 60 * 1000;
export const QUOTA_BACKOFF_BASE_MS = 15_000;
export const QUOTA_BACKOFF_MAX_MS = 120_000;

import {
  adaptThroughput,
  CIRCUIT_BREAKER_THRESHOLD,
  DEFAULT_EVENTS_PER_SHARD,
  DEFAULT_SHARD_COUNT,
  EVENTS_PER_SHARD_RAMP,
  MAX_EVENTS_PER_SHARD,
  MAX_SHARD_COUNT,
  MIN_EVENTS_PER_SHARD,
  MIN_SHARD_COUNT,
  normalizeEventsPerShard,
  normalizeShardCount,
  QUOTA_ERROR_THRESHOLD,
} from './event-description-throughput-plan.mjs';

export {
  adaptThroughput,
  CIRCUIT_BREAKER_THRESHOLD,
  DEFAULT_EVENTS_PER_SHARD,
  DEFAULT_SHARD_COUNT,
  EVENTS_PER_SHARD_RAMP,
  MAX_EVENTS_PER_SHARD,
  MAX_SHARD_COUNT,
  MIN_EVENTS_PER_SHARD,
  MIN_SHARD_COUNT,
  normalizeEventsPerShard,
  normalizeShardCount,
  QUOTA_ERROR_THRESHOLD,
};

/** Hash the stable event id; the partition never depends on input ordering. */
export function eventIdShard(id, shardCount) {
  const count = normalizeShardCount(shardCount, 0);
  if (!count) throw new Error('shardCount must be an integer between 1 and 4');
  const digest = crypto.createHash('sha256').update(String(id)).digest();
  return digest.readUInt32BE(0) % count;
}

/**
 * Partition an already priority-sorted queue. Each shard keeps the global
 * ordering of its own members, while the hash makes the slices disjoint and
 * exhaustive for every fixed shard count.
 */
export function partitionQueue(queue, shardCount) {
  const count = normalizeShardCount(shardCount, 0);
  if (!count) throw new Error('shardCount must be an integer between 1 and 4');
  const shards = Array.from({ length: count }, () => []);
  for (const record of queue || []) {
    if (!record?.id) continue;
    shards[eventIdShard(record.id, count)].push(record);
  }
  return shards;
}

export function selectShardQueue(queue, { shardCount = 1, shardIndex = 0, limit = Infinity } = {}) {
  const count = normalizeShardCount(shardCount, 0);
  const index = Number.parseInt(String(shardIndex), 10);
  if (!count || !Number.isInteger(index) || index < 0 || index >= count) {
    throw new Error('shardIndex must identify one of the configured shards');
  }
  const selected = partitionQueue(queue, count)[index];
  const max = Number.isFinite(limit) ? Math.max(0, Number.parseInt(String(limit), 10)) : selected.length;
  return selected.slice(0, Number.isInteger(max) ? max : selected.length);
}

export function rejectionMemoryKey(id, sourceHash) {
  return rewriteCacheKey(id, sourceHash);
}

export function isValidRejectionMemoryEntry(entry, { id, sourceHash } = {}) {
  return Boolean(
    entry
      && typeof entry.id === 'string'
      && entry.id === id
      && isValidSourceDescriptionHash(sourceHash)
      && entry.sourceDescriptionHash === sourceHash
      && typeof entry.code === 'string'
      && /^[a-z0-9-]+$/u.test(entry.code)
      && Number.isInteger(entry.rejectedRuns)
      && entry.rejectedRuns >= 1
      && entry.rejectedRuns <= MAX_REJECTION_RUNS
      && typeof entry.lastAttemptAt === 'string'
      && Number.isFinite(Date.parse(entry.lastAttemptAt))
      && typeof entry.policyVersion === 'string'
      && /^[a-z0-9-]+$/u.test(entry.policyVersion)
      && typeof entry.promptVersion === 'string'
      && /^[a-z0-9-]+$/u.test(entry.promptVersion),
  );
}

export function rejectionWaitMs(rejectedRuns, baseMs = REJECTION_WAIT_BASE_MS) {
  const runs = Math.max(1, Number.parseInt(String(rejectedRuns), 10) || 1);
  return Math.max(0, Number(baseMs) || 0) * (2 ** (runs - 1));
}

/** Return the queue state without persisting a derived status in the cache. */
export function rejectionStatus(
  entry,
  {
    id,
    sourceHash,
    now = new Date(),
    policyVersion = EVENT_DESCRIPTION_POLICY_VERSION,
    promptVersion = EVENT_DESCRIPTION_PROMPT_VERSION,
  } = {},
) {
  if (!isValidRejectionMemoryEntry(entry, { id, sourceHash })) return 'new';
  if (entry.policyVersion !== policyVersion || entry.promptVersion !== promptVersion) return 'retryable';
  if (entry.rejectedRuns >= MAX_REJECTION_RUNS) return 'parked';
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const lastAttemptMs = Date.parse(entry.lastAttemptAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastAttemptMs)) return 'retryable';
  return nowMs >= lastAttemptMs + rejectionWaitMs(entry.rejectedRuns) ? 'retryable' : 'waiting';
}

/** A parked fallback with no new supported wording stays parked for this policy/prompt. */
export function isParkedUnchangedRejection(
  entry,
  {
    id,
    sourceHash,
    policyVersion = EVENT_DESCRIPTION_POLICY_VERSION,
    promptVersion = EVENT_DESCRIPTION_PROMPT_VERSION,
  } = {},
) {
  return Boolean(
    isValidRejectionMemoryEntry(entry, { id, sourceHash })
      && entry.code === 'parked-unchanged'
      && entry.policyVersion === policyVersion
      && entry.promptVersion === promptVersion,
  );
}

/** Input-budget skips never reached the provider and must not consume retry memory. */
export function shouldPersistRejectionMemory({ definitive = false, code = '' } = {}) {
  return Boolean(definitive) && code !== 'input-budget';
}

/** Add one run-level rejection using only the public-safe memory fields. */
export function recordRejectionMemory(
  memory,
  { id, sourceDescriptionHash: sourceHash },
  code,
  {
    now = new Date(),
    policyVersion = EVENT_DESCRIPTION_POLICY_VERSION,
    promptVersion = EVENT_DESCRIPTION_PROMPT_VERSION,
  } = {},
) {
  if (!memory || typeof memory !== 'object' || !id || !isValidSourceDescriptionHash(sourceHash) || !/^[a-z0-9-]+$/u.test(String(code))) return null;
  const key = rejectionMemoryKey(id, sourceHash);
  const previous = memory?.[key];
  const sameContext = isValidRejectionMemoryEntry(previous, { id, sourceHash })
    && previous.policyVersion === policyVersion
    && previous.promptVersion === promptVersion;
  const rejectedRuns = sameContext ? Math.min(MAX_REJECTION_RUNS, previous.rejectedRuns + 1) : 1;
  const entry = {
    id,
    sourceDescriptionHash: sourceHash,
    code: String(code),
    rejectedRuns,
    lastAttemptAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    policyVersion,
    promptVersion,
  };
  memory[key] = entry;
  return entry;
}

function cacheIsDisplayableForEvent(event, cache, sourceRecord, hash) {
  if (event?.descriptionRewriteValidated === true && typeof event.description === 'string' && event.description.trim()) {
    return true;
  }
  if (!sourceRecord || sourceRecord.id !== event?.id || sourceRecord.sourceDescriptionHash !== hash) return false;
  const computedHash = sourceDescriptionHash({
    description: sourceRecord.sourceDescription,
    descriptionByLocale: sourceRecord.sourceDescriptionByLocale,
  });
  if (computedHash !== hash) return false;
  const candidate = {
    ...event,
    sourceDescriptionHash: hash,
    ...(sourceRecord.sourceDescription ? { sourceDescription: sourceRecord.sourceDescription } : {}),
    ...(sourceRecord.sourceDescriptionByLocale ? { sourceDescriptionByLocale: sourceRecord.sourceDescriptionByLocale } : {}),
  };
  return Boolean(applyDescriptionRewrite(candidate, cache)?.description);
}

export function queueStateForEvent(event, cache, { now = new Date(), sourceRecord } = {}) {
  const hash = event?.sourceDescriptionHash || sourceDescriptionHash(event);
  if (!event?.id || !isValidSourceDescriptionHash(hash)) return 'not-candidate';
  const entries = cache?.entries && typeof cache.entries === 'object' ? cache.entries : {};
  const cacheEntry = entries[rewriteCacheKey(event.id, hash)];
  if (
    isValidRewriteCacheEntry(cacheEntry, { id: event.id, sourceHash: hash })
    && cacheIsDisplayableForEvent(event, cache, sourceRecord, hash)
  ) return 'accepted';
  const rejections = cache?.rejections && typeof cache.rejections === 'object' ? cache.rejections : {};
  return rejectionStatus(rejections[rejectionMemoryKey(event.id, hash)], {
    id: event.id,
    sourceHash: hash,
    now,
  });
}

export function summarizeRewriteQueue(dataset, cache, { now = new Date(), sourceRecords = [] } = {}) {
  const inputHashesById = new Map();
  const sourceRecordsByKey = new Map();
  for (const record of sourceRecords || []) {
    if (!record?.id) continue;
    const hash = typeof record.sourceDescriptionHash === 'string' && record.sourceDescriptionHash
      ? record.sourceDescriptionHash
      : sourceDescriptionHash({
        description: record.sourceDescription,
        descriptionByLocale: record.sourceDescriptionByLocale,
      });
    if (!hash) continue;
    sourceRecordsByKey.set(rewriteCacheKey(record.id, hash), record);
    const hashes = inputHashesById.get(record.id) || new Set();
    hashes.add(hash);
    inputHashesById.set(record.id, hashes);
  }
  const counts = {
    pending: 0,
    toAttempt: 0,
    neverAttempted: 0,
    retryable: 0,
    waitingRetry: 0,
    parked: 0,
    accepted: 0,
    pendingWithoutInputText: 0,
    pendingWithMismatchedSourceFingerprint: 0,
  };
  for (const event of dataset?.events || []) {
    const currentHash = event.sourceDescriptionHash || sourceDescriptionHash(event);
    const sourceRecord = sourceRecordsByKey.get(rewriteCacheKey(event.id, currentHash));
    const state = queueStateForEvent(event, cache, { now, sourceRecord });
    if (state === 'accepted') {
      counts.accepted += 1;
    } else if (state === 'new') {
      counts.pending += 1;
      counts.toAttempt += 1;
      counts.neverAttempted += 1;
    } else if (state === 'retryable') {
      counts.pending += 1;
      counts.toAttempt += 1;
      counts.retryable += 1;
    } else if (state === 'waiting' || state === 'parked') {
      counts.pending += 1;
      counts[state === 'waiting' ? 'waitingRetry' : 'parked'] += 1;
    }
    if (state !== 'not-candidate' && state !== 'accepted') {
      const inputHashes = inputHashesById.get(event.id);
      if (!inputHashes?.size) counts.pendingWithoutInputText += 1;
      else if (!inputHashes.has(currentHash)) counts.pendingWithMismatchedSourceFingerprint += 1;
    }
  }
  return { ...counts, workable: counts.toAttempt + counts.waitingRetry };
}

/** Keep first attempts ahead of retries while preserving the caller's date order. */
export function compareQueueAttemptPriority(left, right) {
  const leftRank = left?.selectionClass === 'new' ? 0 : 1;
  const rightRank = right?.selectionClass === 'new' ? 0 : 1;
  return leftRank - rightRank;
}

function stableValue(value) {
  return JSON.stringify(value);
}

function sortedEntries(entries) {
  return Object.fromEntries(Object.entries(entries || {}).sort(([left], [right]) => left.localeCompare(right)));
}

/**
 * Merge shard deltas into the current cache without replacing newer main data.
 * A repeated merge has the same entries, and duplicate shard keys are resolved
 * deterministically instead of depending on artifact download order.
 */
export function mergeRewriteCaches(baseCache, shardCaches = []) {
  const baseEntries = baseCache?.entries && typeof baseCache.entries === 'object'
    ? baseCache.entries
    : {};
  const entries = { ...baseEntries };
  const baseKeys = new Set(Object.keys(baseEntries));
  let duplicateKeys = 0;
  let preservedBaseKeys = 0;

  const caches = [...shardCaches].sort((left, right) => stableValue(left).localeCompare(stableValue(right)));
  for (const cache of caches) {
    const shardEntries = cache?.entries && typeof cache.entries === 'object' ? cache.entries : {};
    for (const key of Object.keys(shardEntries).sort()) {
      const candidate = shardEntries[key];
      if (!Object.prototype.hasOwnProperty.call(entries, key)) {
        entries[key] = candidate;
        continue;
      }
      if (stableValue(entries[key]) === stableValue(candidate)) continue;
      duplicateKeys += 1;
      if (baseKeys.has(key)) {
        // The checkout's current cache is authoritative when main advanced
        // while shards were running; the exact source hash still gates use.
        preservedBaseKeys += 1;
        continue;
      }
      if (stableValue(candidate).localeCompare(stableValue(entries[key])) < 0) entries[key] = candidate;
    }
  }

  const baseRejections = baseCache?.rejections && typeof baseCache.rejections === 'object'
    ? baseCache.rejections
    : {};
  const rejections = {};
  for (const [key, candidate] of Object.entries(baseRejections)) {
    if (
      isValidRejectionMemoryEntry(candidate, { id: candidate?.id, sourceHash: candidate?.sourceDescriptionHash })
      && key === rejectionMemoryKey(candidate.id, candidate.sourceDescriptionHash)
    ) rejections[key] = candidate;
  }
  let duplicateRejectionKeys = 0;
  for (const cache of caches) {
    const shardRejections = cache?.rejections && typeof cache.rejections === 'object' ? cache.rejections : {};
    for (const key of Object.keys(shardRejections).sort()) {
      const candidate = shardRejections[key];
      if (!isValidRejectionMemoryEntry(candidate, { id: candidate?.id, sourceHash: candidate?.sourceDescriptionHash })) continue;
      const existing = rejections[key];
      if (!existing) {
        rejections[key] = candidate;
        continue;
      }
      if (stableValue(existing) === stableValue(candidate)) continue;
      duplicateRejectionKeys += 1;
      const existingRuns = Number(existing.rejectedRuns) || 0;
      const candidateRuns = Number(candidate.rejectedRuns) || 0;
      const existingAt = Date.parse(existing.lastAttemptAt) || 0;
      const candidateAt = Date.parse(candidate.lastAttemptAt) || 0;
      if (
        candidateRuns > existingRuns
        || (candidateRuns === existingRuns && candidateAt > existingAt)
        || (candidateRuns === existingRuns && candidateAt === existingAt && stableValue(candidate).localeCompare(stableValue(existing)) < 0)
      ) rejections[key] = candidate;
    }
  }
  for (const key of Object.keys(entries)) delete rejections[key];

  return {
    ...baseCache,
    schemaVersion: EVENT_DESCRIPTION_CACHE_SCHEMA_VERSION,
    entries: sortedEntries(entries),
    rejections: sortedEntries(rejections),
    mergeStats: { duplicateKeys, preservedBaseKeys, duplicateRejectionKeys },
  };
}

export function classifyCodexFailure(error) {
  const message = `${error?.name || ''} ${error?.message || error || ''}`.toLowerCase();
  if (/(?:\b429\b|rate[ -]?limit|rate_limit|quota|too many requests|resource exhausted|usage limit|session limit|request limit exhausted|limit reached|capacity)/u.test(message)) {
    return 'quota';
  }
  if (/(?:timeout|timed out|deadline exceeded|queue wait)/u.test(message)) return 'timeout';
  if (/(?:temporarily unavailable|connection closed|socket|econn|broker)/u.test(message)) return 'transport';
  return 'provider';
}

export function isCircuitBreakerFailure(kind) {
  return kind === 'quota' || kind === 'timeout' || kind === 'transport';
}

export function exponentialBackoffMs(failureStreak, baseMs = QUOTA_BACKOFF_BASE_MS, maxMs = QUOTA_BACKOFF_MAX_MS) {
  const streak = Math.max(1, Number.parseInt(String(failureStreak), 10) || 1);
  const base = Math.max(0, Number.parseInt(String(baseMs), 10) || 0);
  const ceiling = Math.max(base, Number.parseInt(String(maxMs), 10) || base);
  return Math.min(ceiling, base * (2 ** (streak - 1)));
}

export function countPendingEvents(dataset, cache) {
  return summarizeRewriteQueue(dataset, cache).pending;
}

export function readJsonFile(filePath, fallback = null) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export {
  emptyRewriteStats,
  REJECTION_MEMORY_SCHEMA_VERSION,
  THROUGHPUT_SCHEMA_VERSION,
};
