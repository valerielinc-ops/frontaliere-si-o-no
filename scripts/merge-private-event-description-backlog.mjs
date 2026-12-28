#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allEndedEvents } from './lib/events-retention.mjs';
import {
  applyDescriptionRewrite,
  isValidSourceDescriptionHash,
  sourceDescriptionHash,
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

function validateSourceRecord(record, { requireSourceKey = true } = {}) {
  const id = typeof record?.id === 'string' ? record.id.trim() : '';
  const sourceKey = typeof record?.sourceKey === 'string' ? record.sourceKey.trim() : '';
  const suppliedHash = record?.sourceDescriptionHash;
  if (!id || !isValidSourceDescriptionHash(suppliedHash)) {
    throw new Error('private event-description record is invalid');
  }
  if (requireSourceKey && !safeSourceKey(sourceKey)) {
    throw new Error('private event-description source key is invalid');
  }
  if (sourceKey && !safeSourceKey(sourceKey)) {
    throw new Error('private event-description source key is invalid');
  }
  const computedHash = sourceDescriptionHash({
    description: record.sourceDescription,
    descriptionByLocale: record.sourceDescriptionByLocale,
  });
  if (computedHash !== suppliedHash) throw new Error('private event-description fingerprint mismatch');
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
    throw new Error('private event-description input could not be read or parsed');
  }
}

function readRewriteCache(cachePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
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

function mergeRecords({ baseline, incoming, sourceSnapshots, completedSources, cache, todayIso, preserveBaseline }) {
  const output = stableRecordMap(baseline);
  if (!preserveBaseline) {
    for (const [key, record] of output) {
      if (!completedSources.has(record.sourceKey)) continue;
      const snapshot = sourceSnapshots.get(record.sourceKey);
      if (!snapshot) continue;
      const event = snapshot.eventsById.get(record.id);
      if (!event || event.sourceDescriptionHash !== record.sourceDescriptionHash || snapshot.endedIds.has(record.id)) {
        output.delete(key);
        continue;
      }
      if (hasApplicableRewrite(event, record, cache)) output.delete(key);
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
  return output;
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
  if (!Number.isInteger(maxCasAttempts) || maxCasAttempts < 1) throw new Error('invalid private event-description retry count');
  const inputDocument = readInputDocument(inputPath);
  const incoming = inputDocument.records.map((record) => validateSourceRecord(record));
  const expectedSources = new Set(expectedSourceKeys);
  const completedSources = new Set(completedSourceKeys);
  if ([...expectedSources].some((key) => !safeSourceKey(key))) throw new Error('expected source key is invalid');
  if ([...completedSources].some((key) => !safeSourceKey(key))) throw new Error('completed source key is invalid');
  if (expectedSources.size && [...completedSources].some((key) => !expectedSources.has(key))) {
    throw new Error('completed source is outside the declared run scope');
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
  if (!bucket) throw new Error('private event-description merge dependencies are required');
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
    const baseline = parseRecordDocument(snapshot.content).map((record) => validateSourceRecord(record, { requireSourceKey: false }));
    const baselineMap = stableRecordMap(baseline);
    const output = mergeRecords({
      baseline,
      incoming,
      sourceSnapshots,
      completedSources,
      cache,
      todayIso,
      preserveBaseline,
    });
    const counts = safeSummary(countsFor(baseline, output, incoming.length));
    if (counts.total < baseline.length / 2) {
      log(JSON.stringify(counts));
      throw new Error('private event-description collapse guard refused the write');
    }
    if (mapsEqual(baselineMap, output)) {
      log(JSON.stringify(counts));
      return { written: false, skipped: false, counts };
    }

    const payload = Buffer.from(serializeRecords(output.values()));
    await ensureBackup(bucket, snapshot, { object: backlogObject });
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
        throw new Error('private event-description write outcome could not be confirmed');
      }
      if (attempt + 1 >= maxCasAttempts) throw new Error('private event-description concurrent writes did not settle');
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
  throw new Error('private event-description merge attempts exhausted');
}

function optionValue(args, name, fallback = undefined) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
  return value;
}

function repeatedOptionValues(args, name) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== name) continue;
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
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
    bucket: await privateEventDescriptionBucket(),
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    await main();
  } catch {
    console.error('[merge-private-event-description-backlog] merge refused; no source text logged');
    process.exitCode = 1;
  }
}
