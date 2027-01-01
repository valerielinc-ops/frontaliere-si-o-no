#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { allEndedEvents } from './lib/events-retention.mjs';
import {
  applyDescriptionRewrite,
  isValidSourceDescriptionHash,
  sourceDescriptionHash,
  loadEventDescriptionRewriteCache,
} from './lib/event-description-policy.mjs';
import {
  EVENT_DESCRIPTION_BACKLOG_OBJECT,
  ensurePrivateEventDescriptionSourcesBackup,
  isPrivateEventSourceGenerationMismatch,
  readPrivateEventDescriptionSourcesSnapshot,
  uploadPrivateEventDescriptionSources,
  privateEventDescriptionBucket,
} from './lib/private-event-description-sources.mjs';

const DEFAULT_SOURCE_DIR = path.resolve('data/events/by-source');
const DEFAULT_CACHE_PATH = path.resolve('data/events-description-rewrites.json');
const DEFAULT_MAX_CAS_ATTEMPTS = 3;

/**
 * Closed list of refusal reasons. Only these codes may reach a public log:
 * error messages, record ids, fingerprints and source text never do.
 */
export const MERGE_REFUSAL_CODES = Object.freeze([
  'arguments-invalid',
  'input-unreadable',
  'input-record-invalid',
  'input-fingerprint-mismatch',
  'scope-invalid',
  'storage-unavailable',
  'backlog-unreadable',
  'backlog-record-invalid',
  'backlog-fingerprint-mismatch',
  'collapse-guard',
  'backup-refused',
  'write-contention',
  'write-unconfirmed',
]);

class MergeRefusal extends Error {
  constructor(refusalCode, message) {
    super(message);
    this.refusalCode = refusalCode;
  }
}

export function mergeRefusalCode(error) {
  return error instanceof MergeRefusal && MERGE_REFUSAL_CODES.includes(error.refusalCode)
    ? error.refusalCode
    : 'unexpected';
}

function parseRecordDocument(raw) {
  const source = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '');
  const trimmed = source.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.records)) return parsed.records;
    return [parsed];
  } catch {
    return trimmed.split(/\r?\n/).map((line) => JSON.parse(line));
  }
}

function safeSourceKey(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/.test(value);
}

function validateSourceRecord(record, { origin = 'input', requireSourceKey = true } = {}) {
  const id = typeof record?.id === 'string' ? record.id.trim() : '';
  const sourceKey = typeof record?.sourceKey === 'string' ? record.sourceKey.trim() : '';
  const suppliedHash = record?.sourceDescriptionHash;
  if (!id || !isValidSourceDescriptionHash(suppliedHash)) {
    throw new MergeRefusal(`${origin}-record-invalid`, 'private event-description record is invalid');
  }
  if ((requireSourceKey || sourceKey) && !safeSourceKey(sourceKey)) {
    throw new MergeRefusal(`${origin}-record-invalid`, 'private event-description source key is invalid');
  }
  const computedHash = sourceDescriptionHash({
    description: record.sourceDescription,
    descriptionByLocale: record.sourceDescriptionByLocale,
  });
  if (computedHash !== suppliedHash) {
    throw new MergeRefusal(`${origin}-fingerprint-mismatch`, 'private event-description fingerprint mismatch');
  }
  return { ...record, id, ...(sourceKey ? { sourceKey } : {}) };
}

function recordKey(record) {
  return JSON.stringify([record.id, record.sourceDescriptionHash]);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function stableRecordMap(records) {
  const result = new Map();
  for (const record of records) result.set(recordKey(record), record);
  return result;
}

function serializeRecords(records) {
  const ordered = [...records].sort((left, right) => recordKey(left).localeCompare(recordKey(right)));
  return ordered.length
    ? `${ordered.map((record) => JSON.stringify(stableValue(record))).join('\n')}\n`
    : '';
}

function readInputDocument(inputPath) {
  if (!inputPath) return { state: 'unwired', records: [] };
  try {
    const raw = fs.readFileSync(inputPath);
    if (!raw.toString('utf8').trim()) return { state: 'empty', records: [] };
    const records = parseRecordDocument(raw);
    return records.length ? { state: 'records', records } : { state: 'empty', records: [] };
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'missing', records: [] };
    throw new MergeRefusal('input-unreadable', 'private event-description input could not be read or parsed');
  }
}

function readBacklogRecords(content) {
  let records;
  try {
    records = parseRecordDocument(content);
  } catch {
    throw new MergeRefusal('backlog-unreadable', 'private event-description backlog could not be parsed');
  }
  return records.map((record) => validateSourceRecord(record, { origin: 'backlog', requireSourceKey: false }));
}

function readRewriteCache(cachePath) {
  try {
    // Expands the archived years too. An unreadable part means the cache cannot
    // prove anything was rewritten, so every baseline record stays.
    return fs.existsSync(cachePath) ? loadEventDescriptionRewriteCache(cachePath) : null;
  } catch {
    return null;
  }
}

function readSourceSnapshot(sourceDir, sourceKey, todayIso) {
  if (!safeSourceKey(sourceKey)) return null;
  const root = path.resolve(sourceDir);
  const file = path.resolve(root, `${sourceKey}.json`);
  if (!file.startsWith(`${root}${path.sep}`)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed?.events)) return null;
  const eventsById = new Map();
  for (const event of parsed.events) {
    if (typeof event?.id !== 'string' || !event.id.trim()) return null;
    const id = event.id.trim();
    if (eventsById.has(id)) return null;
    eventsById.set(id, event);
  }
  const endedIds = new Set(allEndedEvents([...eventsById.values()], todayIso).map((event) => String(event.id)));
  return { eventsById, endedIds };
}

function hasApplicableRewrite(event, record, cache) {
  if (!cache) return false;
  try {
    const candidate = {
      ...event,
      sourceDescriptionHash: record.sourceDescriptionHash,
      ...(record.sourceDescription ? { sourceDescription: record.sourceDescription } : {}),
      ...(record.sourceDescriptionByLocale ? { sourceDescriptionByLocale: record.sourceDescriptionByLocale } : {}),
    };
    return Boolean(applyDescriptionRewrite(candidate, cache)?.description);
  } catch {
    return false;
  }
}

function currentSourceRecord(record, sourceSnapshots) {
  const snapshot = sourceSnapshots.get(record.sourceKey);
  const event = snapshot?.eventsById.get(record.id);
  if (!event || event.sourceDescriptionHash !== record.sourceDescriptionHash) return null;
  return { snapshot, event };
}

/** Why a baseline row leaves the backlog, or null when it stays. */
function removalReason(record, snapshot, cache) {
  const event = snapshot.eventsById.get(record.id);
  if (!event) return 'missing';
  if (snapshot.endedIds.has(record.id)) return 'ended';
  if (event.sourceDescriptionHash !== record.sourceDescriptionHash) return 'superseded';
  return hasApplicableRewrite(event, record, cache) ? 'rewritten' : null;
}

function mergeRecords({ baseline, incoming, sourceSnapshots, completedSources, cache, todayIso, preserveBaseline }) {
  const output = stableRecordMap(baseline);
  const removedByReason = { ended: 0, rewritten: 0, superseded: 0, missing: 0 };
  if (!preserveBaseline) {
    for (const [key, record] of output) {
      if (!completedSources.has(record.sourceKey)) continue;
      const snapshot = sourceSnapshots.get(record.sourceKey);
      if (!snapshot) continue;
      const reason = removalReason(record, snapshot, cache);
      if (!reason) continue;
      output.delete(key);
      removedByReason[reason] += 1;
    }
  }

  for (const record of incoming) {
    if (!completedSources.has(record.sourceKey)) continue;
    const current = currentSourceRecord(record, sourceSnapshots);
    if (!current || current.snapshot.endedIds.has(record.id)) continue;
    if (hasApplicableRewrite(current.event, record, cache)) continue;
    const key = recordKey(record);
    if (preserveBaseline && output.has(key)) continue;
    output.set(key, record);
  }
  return { output, removedByReason };
}

/**
 * A finished job is not a loss: rows of ended events and rows whose rewrite is
 * already applied leave the baseline before the comparison. What remains must
 * not halve, so a truncated slice or a changed fingerprint still stops the write.
 */
function isBacklogCollapse({ baselineSize, outputSize, removedByReason }) {
  const stillNeeded = baselineSize - removedByReason.ended - removedByReason.rewritten;
  return outputSize < stillNeeded / 2;
}

function countsFor(baseline, output, received) {
  const before = stableRecordMap(baseline);
  const added = [...output.keys()].filter((key) => !before.has(key)).length;
  const removed = [...before.keys()].filter((key) => !output.has(key)).length;
  return { received, added, removed, total: output.size };
}

function mapsEqual(left, right) {
  if (left.size !== right.size) return false;
  for (const [key, record] of left) {
    if (!right.has(key)) return false;
    if (JSON.stringify(stableValue(record)) !== JSON.stringify(stableValue(right.get(key)))) return false;
  }
  return true;
}

function sourceSnapshotsFor({ sourceDir, records, completedSources, todayIso }) {
  const keys = new Set([...completedSources]);
  for (const record of records) {
    if (record.sourceKey && completedSources.has(record.sourceKey)) keys.add(record.sourceKey);
  }
  return new Map([...keys].map((key) => [key, readSourceSnapshot(sourceDir, key, todayIso)]));
}

/** Merge a crawl delta without replacing data changed by another writer. */
export async function mergePrivateEventDescriptionBacklog({
  inputPath,
  bucket,
  sourceDir = DEFAULT_SOURCE_DIR,
  cachePath = DEFAULT_CACHE_PATH,
  expectedSourceKeys = [],
  completedSourceKeys = [],
  todayIso = new Date().toISOString().slice(0, 10),
  maxCasAttempts = DEFAULT_MAX_CAS_ATTEMPTS,
  log = () => {},
  warn = () => {},
  backlogObject = EVENT_DESCRIPTION_BACKLOG_OBJECT,
  ensureBackup = ensurePrivateEventDescriptionSourcesBackup,
  readSnapshot = readPrivateEventDescriptionSourcesSnapshot,
  upload = uploadPrivateEventDescriptionSources,
} = {}) {
  if (!Number.isInteger(maxCasAttempts) || maxCasAttempts < 1) {
    throw new MergeRefusal('arguments-invalid', 'invalid private event-description retry count');
  }
  const inputDocument = readInputDocument(inputPath);
  const incoming = inputDocument.records.map((record) => validateSourceRecord(record));
  const expectedSources = new Set(expectedSourceKeys);
  const completedSources = new Set(completedSourceKeys);
  if ([...expectedSources].some((key) => !safeSourceKey(key))) {
    throw new MergeRefusal('scope-invalid', 'expected source key is invalid');
  }
  if ([...completedSources].some((key) => !safeSourceKey(key))) {
    throw new MergeRefusal('scope-invalid', 'completed source key is invalid');
  }
  if (expectedSources.size && [...completedSources].some((key) => !expectedSources.has(key))) {
    throw new MergeRefusal('scope-invalid', 'completed source is outside the declared run scope');
  }
  const partialSourceCount = [...expectedSources].filter((key) => !completedSources.has(key)).length;
  const sourceScope = expectedSources.size ? (partialSourceCount ? 'partial' : 'complete') : 'unspecified';
  const safeSummary = (counts) => ({ ...counts, inputState: inputDocument.state, sourceScope, partialSourceCount });
  if (inputDocument.state !== 'records' || incoming.length === 0) {
    const counts = safeSummary({ received: incoming.length, added: 0, removed: 0, total: 0 });
    warn(`::warning::private event-description merge skipped; input state ${inputDocument.state}`);
    log(JSON.stringify(counts));
    return { written: false, skipped: true, counts };
  }
  if (!bucket) throw new MergeRefusal('storage-unavailable', 'private event-description merge dependencies are required');
  const recordsForSnapshots = incoming;
  const sourceSnapshots = sourceSnapshotsFor({ sourceDir, records: recordsForSnapshots, completedSources, todayIso });
  const cache = readRewriteCache(cachePath);
  let snapshot;
  try {
    snapshot = await readSnapshot(bucket, backlogObject);
  } catch {
    warn('::warning::private event-description backlog unavailable; merge skipped without writing');
    const counts = safeSummary({ received: incoming.length, added: 0, removed: 0, total: 0 });
    log(JSON.stringify(counts));
    return { written: false, skipped: true, counts };
  }
  if (!snapshot) {
    warn('::warning::private event-description backlog absent; bootstrap refused');
    const counts = safeSummary({ received: incoming.length, added: 0, removed: 0, total: 0 });
    log(JSON.stringify(counts));
    return { written: false, skipped: true, counts };
  }

  let preserveBaseline = false;
  for (let attempt = 0; attempt < maxCasAttempts; attempt += 1) {
    const baseline = readBacklogRecords(snapshot.content);
    const baselineMap = stableRecordMap(baseline);
    const { output, removedByReason } = mergeRecords({
      baseline,
      incoming,
      sourceSnapshots,
      completedSources,
      cache,
      todayIso,
      preserveBaseline,
    });
    const counts = safeSummary({ ...countsFor(baseline, output, incoming.length), removedByReason });
    if (isBacklogCollapse({ baselineSize: baselineMap.size, outputSize: output.size, removedByReason })) {
      log(JSON.stringify(counts));
      throw new MergeRefusal('collapse-guard', 'private event-description collapse guard refused the write');
    }
    if (mapsEqual(baselineMap, output)) {
      log(JSON.stringify(counts));
      return { written: false, skipped: false, counts };
    }

    const payload = Buffer.from(serializeRecords(output.values()));
    try {
      await ensureBackup(bucket, snapshot, { object: backlogObject });
    } catch (error) {
      throw new MergeRefusal('backup-refused', error?.message);
    }
    try {
      await upload(bucket, payload, backlogObject, { expectedGeneration: snapshot.generation });
      log(JSON.stringify(counts));
      return { written: true, skipped: false, counts };
    } catch (error) {
      if (!isPrivateEventSourceGenerationMismatch(error)) {
        try {
          const afterError = await readSnapshot(bucket, backlogObject);
          if (afterError && Buffer.from(afterError.content).equals(payload)) {
            log(JSON.stringify(counts));
            return { written: true, skipped: false, counts };
          }
        } catch { /* The next scheduled merge will retry from a fresh snapshot. */ }
        throw new MergeRefusal('write-unconfirmed', 'private event-description write outcome could not be confirmed');
      }
      if (attempt + 1 >= maxCasAttempts) {
        throw new MergeRefusal('write-contention', 'private event-description concurrent writes did not settle');
      }
      try {
        snapshot = await readSnapshot(bucket, backlogObject);
      } catch {
        warn('::warning::private event-description backlog changed but cannot be reread; merge skipped without writing');
        const skippedCounts = safeSummary({ received: incoming.length, added: 0, removed: 0, total: 0 });
        log(JSON.stringify(skippedCounts));
        return { written: false, skipped: true, counts: skippedCounts };
      }
      if (!snapshot) {
        warn('::warning::private event-description backlog disappeared; bootstrap refused');
        const skippedCounts = safeSummary({ received: incoming.length, added: 0, removed: 0, total: 0 });
        log(JSON.stringify(skippedCounts));
        return { written: false, skipped: true, counts: skippedCounts };
      }
      preserveBaseline = true;
    }
  }
  throw new MergeRefusal('write-contention', 'private event-description merge attempts exhausted');
}

/** Open the private bucket; its error text stays out of the caller's log. */
export async function openPrivateBacklogBucket(openBucket = privateEventDescriptionBucket) {
  try {
    return await openBucket();
  } catch {
    throw new MergeRefusal('storage-unavailable', 'private event-description storage could not be opened');
  }
}

function optionValue(args, name, fallback = undefined) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new MergeRefusal('arguments-invalid', `${name} requires a value`);
  return value;
}

function repeatedOptionValues(args, name) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== name) continue;
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new MergeRefusal('arguments-invalid', `${name} requires a value`);
    values.push(value);
  }
  return values;
}

async function main(argv = process.argv.slice(2)) {
  const inputPath = optionValue(argv, '--input', process.env.EVENT_DESCRIPTION_SOURCE_EXPORT_PATH || '');
  const expectedSourceKeys = repeatedOptionValues(argv, '--expected-source');
  const completedSourceKeys = repeatedOptionValues(argv, '--completed-source');
  const inputDocument = readInputDocument(inputPath);
  const dependencies = {
    inputPath,
    sourceDir: path.resolve(optionValue(argv, '--source-dir', DEFAULT_SOURCE_DIR)),
    cachePath: path.resolve(optionValue(argv, '--cache', DEFAULT_CACHE_PATH)),
    expectedSourceKeys,
    completedSourceKeys,
    log: (line) => console.log(line),
    warn: (line) => console.warn(line),
  };
  if (inputDocument.state !== 'records' || inputDocument.records.length === 0) {
    return mergePrivateEventDescriptionBacklog({ ...dependencies, bucket: null });
  }
  return mergePrivateEventDescriptionBacklog({
    ...dependencies,
    bucket: await openPrivateBacklogBucket(),
  });
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`[merge-private-event-description-backlog] merge refused: ${mergeRefusalCode(error)}; no source text logged`);
    process.exitCode = 1;
  }
}
