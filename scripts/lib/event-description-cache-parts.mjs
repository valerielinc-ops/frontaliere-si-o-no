import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { serializeEventRewriteArchive, assertEventDataGitSize } from './event-data-json.mjs';
import { EVENTS_PART_MAX_BYTES, EVENTS_PUBLIC_PAST_DAYS } from './events-dataset-split.mjs';

const ARCHIVE_ROOT = 'events-riscritture-archivio';
const DAY_MS = 24 * 60 * 60 * 1000;

function isObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sortedRecordMap(value) {
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
}

function stableJson(value) {
  return JSON.stringify(value) ?? '';
}

function newerRewriteEntry(current, candidate) {
  const currentAt = Date.parse(current?.rewrittenAt) || 0;
  const candidateAt = Date.parse(candidate?.rewrittenAt) || 0;
  if (candidateAt !== currentAt) return candidateAt > currentAt ? candidate : current;
  return stableJson(candidate).localeCompare(stableJson(current)) < 0 ? candidate : current;
}

function newerRejection(current, candidate) {
  const currentRuns = Number(current?.rejectedRuns) || 0;
  const candidateRuns = Number(candidate?.rejectedRuns) || 0;
  const currentAt = Date.parse(current?.lastAttemptAt) || 0;
  const candidateAt = Date.parse(candidate?.lastAttemptAt) || 0;
  if (candidateRuns !== currentRuns) return candidateRuns > currentRuns ? candidate : current;
  if (candidateAt !== currentAt) return candidateAt > currentAt ? candidate : current;
  return stableJson(candidate).localeCompare(stableJson(current)) < 0 ? candidate : current;
}

function validIsoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function offsetIsoDay(day, offset) {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + offset * DAY_MS).toISOString().slice(0, 10);
}

function safePartPath(dataDir, relativePath, indexFile) {
  if (typeof relativePath !== 'string' || relativePath.includes('\\')) {
    throw new Error(`Invalid event rewrite archive path: ${String(relativePath)}`);
  }
  const segments = relativePath.split('/');
  if (
    path.posix.isAbsolute(relativePath)
    || path.win32.isAbsolute(relativePath)
    || segments.length !== 2
    || segments[0] !== ARCHIVE_ROOT
    || !/^(?:\d{4})(?:-\d+)?\.json$/u.test(segments[1])
    || segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Event rewrite archive path must stay under data/${ARCHIVE_ROOT}/: ${relativePath}`);
  }
  const directory = path.join(dataDir, ARCHIVE_ROOT);
  const file = path.resolve(dataDir, ...segments);
  try {
    const directoryStats = lstatSync(directory);
    if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
      throw new Error(`Event rewrite archive directory must be a regular directory: ${directory}`);
    }
    const fileStats = lstatSync(file);
    if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
      throw new Error(`Event rewrite archive must be a regular file: ${relativePath}`);
    }
    const realDirectory = realpathSync(directory);
    const realFile = realpathSync(file);
    const rel = path.relative(realDirectory, realFile);
    if (rel.startsWith(`..${path.sep}`) || rel === '..' || path.isAbsolute(rel)) {
      throw new Error(`Event rewrite archive path escapes data/${ARCHIVE_ROOT}/: ${relativePath}`);
    }
    return { file: realFile, identity: `${fileStats.dev}:${fileStats.ino}` };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Missing event rewrite archive part ${relativePath} referenced by ${indexFile}`, { cause: error });
    }
    throw error;
  }
}

function parseArchiveFile(file, indexFile) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid event rewrite archive JSON at ${file}: ${error.message}`, { cause: error });
  }
  if (!isObject(parsed) || Object.hasOwn(parsed, 'parts') || !isObject(parsed.entries) || !isObject(parsed.rejections)) {
    throw new Error(`Invalid event rewrite archive at ${file}: entries and rejections objects are required`);
  }
  return parsed;
}

/** Expand an indexed rewrite cache. Missing or malformed archive parts are fatal. */
export function loadEventDescriptionCacheParts(filePath, parsed) {
  if (!Object.hasOwn(parsed, 'parts')) return parsed;
  if (!Array.isArray(parsed.parts)) throw new Error(`Invalid event rewrite cache parts index at ${filePath}: parts must be an array`);
  const entries = isObject(parsed.entries) ? { ...parsed.entries } : {};
  const rejections = isObject(parsed.rejections) ? { ...parsed.rejections } : {};
  const dataDir = path.dirname(path.resolve(filePath));
  const seenPaths = new Set();
  const seenParts = new Set();
  for (const [partIndex, ref] of parsed.parts.entries()) {
    if (!isObject(ref) || typeof ref.path !== 'string' || seenPaths.has(ref.path)) {
      throw new Error(`Invalid event rewrite cache parts index at ${filePath}: parts[${partIndex}] must name a unique part`);
    }
    seenPaths.add(ref.path);
    const { file, identity } = safePartPath(dataDir, ref.path, filePath);
    if (seenParts.has(identity)) throw new Error(`Duplicate physical event rewrite archive referenced by ${filePath}: ${ref.path}`);
    seenParts.add(identity);
    const part = parseArchiveFile(file, filePath);
    for (const [key, value] of Object.entries(part.entries)) {
      entries[key] = Object.hasOwn(entries, key) ? newerRewriteEntry(entries[key], value) : value;
    }
    for (const [key, value] of Object.entries(part.rejections)) {
      rejections[key] = Object.hasOwn(rejections, key) ? newerRejection(rejections[key], value) : value;
    }
  }
  const { parts: _parts, ...metadata } = parsed;
  return { ...metadata, entries, rejections };
}

function eventArchiveYear(event, cutoff) {
  const startDate = event?.startDate;
  const endDate = event?.endDate || startDate;
  if (!validIsoDay(startDate) || !validIsoDay(endDate) || endDate >= cutoff) return '';
  return endDate.slice(0, 4);
}

function estimatedGroupBytes(group) {
  const entryCount = Object.keys(group.entries).length;
  const rejectionCount = Object.keys(group.rejections).length;
  return Buffer.byteLength(JSON.stringify(group), 'utf8') + (entryCount + rejectionCount) * 32;
}

function splitArchiveYear(year, eventGroups, metadata, maxBytes) {
  const groups = [...eventGroups.values()].sort((left, right) => left.id.localeCompare(right.id));
  const safetyMargin = Math.min(256_000, Math.floor(maxBytes * 0.05));
  const targetBytes = Math.max(1, maxBytes - safetyMargin);
  const chunks = [];
  let chunk = { entries: {}, rejections: {} };
  let estimate = 0;
  let chunkHasEvents = false;
  const flush = () => {
    if (!chunkHasEvents) return;
    chunks.push(chunk);
    chunk = { entries: {}, rejections: {} };
    estimate = 0;
    chunkHasEvents = false;
  };

  for (const eventGroup of groups) {
    const nextEstimate = estimatedGroupBytes(eventGroup);
    if (chunkHasEvents && estimate + nextEstimate > targetBytes) flush();
    if (nextEstimate > targetBytes && !chunkHasEvents) {
      chunk = { entries: { ...eventGroup.entries }, rejections: { ...eventGroup.rejections } };
      chunkHasEvents = true;
      estimate = nextEstimate;
      flush();
      continue;
    }
    Object.assign(chunk.entries, eventGroup.entries);
    Object.assign(chunk.rejections, eventGroup.rejections);
    estimate += nextEstimate;
    chunkHasEvents = true;
  }
  flush();

  return chunks.map((archive, index) => {
    const suffix = index === 0 ? '' : `-${index + 1}`;
    const relativePath = `${ARCHIVE_ROOT}/${year}${suffix}.json`;
    const serialized = serializeEventRewriteArchive({
      ...metadata,
      entries: sortedRecordMap(archive.entries),
      rejections: sortedRecordMap(archive.rejections),
    });
    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > maxBytes) throw new Error(`Event rewrite archive ${relativePath} is ${bytes} bytes and exceeds ${maxBytes}`);
    return { path: relativePath, serialized, bytes };
  });
}

/** Build a current cache index and per-year parts for ended events. */
export function splitEventDescriptionRewriteCache(cache, events, {
  todayIso = new Date().toISOString().slice(0, 10),
  maxBytes = EVENTS_PART_MAX_BYTES,
} = {}) {
  if (!isObject(cache) || !isObject(cache.entries)) throw new Error('Cannot split event rewrite cache without entries');
  if (!Array.isArray(events)) throw new Error('Cannot split event rewrite cache without events');
  if (!validIsoDay(todayIso)) throw new Error(`Invalid event rewrite split day: ${String(todayIso)}`);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Event rewrite part maxBytes must be a positive integer');

  const cutoff = offsetIsoDay(todayIso, -EVENTS_PUBLIC_PAST_DAYS);
  const eventsById = new Map(events.filter((event) => typeof event?.id === 'string').map((event) => [event.id, event]));
  const activeEntries = {};
  const activeRejections = {};
  const archives = new Map();

  const assign = (kind, key, value) => {
    const id = typeof value?.id === 'string' ? value.id : '';
    const year = eventArchiveYear(eventsById.get(id), cutoff);
    if (!year) {
      (kind === 'entries' ? activeEntries : activeRejections)[key] = value;
      return;
    }
    let byEvent = archives.get(year);
    if (!byEvent) {
      byEvent = new Map();
      archives.set(year, byEvent);
    }
    let eventGroup = byEvent.get(id);
    if (!eventGroup) {
      eventGroup = { id, entries: {}, rejections: {} };
      byEvent.set(id, eventGroup);
    }
    eventGroup[kind][key] = value;
  };

  for (const [key, value] of Object.entries(cache.entries)) assign('entries', key, value);
  for (const [key, value] of Object.entries(isObject(cache.rejections) ? cache.rejections : {})) assign('rejections', key, value);

  const metadata = Object.fromEntries(Object.entries(cache).filter(([key]) => !['entries', 'rejections', 'parts'].includes(key)));
  const files = [...archives.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([year, groups]) => splitArchiveYear(year, groups, metadata, maxBytes));
  const parts = files.map(({ path: partPath }) => ({ path: partPath }));
  const index = {
    ...metadata,
    entries: sortedRecordMap(activeEntries),
    rejections: sortedRecordMap(activeRejections),
    parts,
  };
  const serializedIndex = serializeEventRewriteArchive(index);
  assertEventDataGitSize(serializedIndex, 'events-description-rewrites.json');
  return { index, serializedIndex, files };
}

function writeAtomically(file, text) {
  const temp = `${file}.tmp-${process.pid}`;
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    writeFileSync(temp, text, { mode: 0o600 });
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Write an indexed rewrite cache; no source descriptions enter these files. */
export function writeEventDescriptionRewriteCache(filePath, cache, events, options = {}) {
  const { index, serializedIndex, files } = splitEventDescriptionRewriteCache(cache, events, options);
  const absoluteIndex = path.resolve(filePath);
  const dataDir = path.dirname(absoluteIndex);
  const archiveDir = path.join(dataDir, ARCHIVE_ROOT);
  const retained = new Set(files.map((file) => path.resolve(dataDir, ...file.path.split('/'))));
  let changed = !existsSync(absoluteIndex) || readFileSync(absoluteIndex, 'utf8') !== serializedIndex;

  for (const file of files) {
    const target = path.resolve(dataDir, ...file.path.split('/'));
    if (!existsSync(target) || readFileSync(target, 'utf8') !== file.serialized) changed = true;
    writeAtomically(target, file.serialized);
  }
  if (existsSync(archiveDir)) {
    for (const entry of readdirSync(archiveDir, { withFileTypes: true })) {
      const file = path.resolve(archiveDir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.json') && !retained.has(file)) changed = true;
    }
  }
  writeAtomically(absoluteIndex, serializedIndex);
  if (existsSync(archiveDir)) {
    for (const entry of readdirSync(archiveDir, { withFileTypes: true })) {
      const file = path.resolve(archiveDir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.json') && !retained.has(file)) rmSync(file, { force: true });
    }
  }
  return { changed, index, files };
}
