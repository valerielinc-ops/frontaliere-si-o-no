import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { serializeEventsDataset } from './event-data-json.mjs';
import { withoutSportsDays } from './sports-days.mjs';

/** Repository paths of the index (or the old single file) and of its parts. */
export const EVENTS_DATASET_FILE = 'data/events.json';
export const EVENTS_PARTS_DIR = 'data/events-parti';
export const EVENTS_PART_MAX_BYTES = 40_000_000;
export const EVENTS_PUBLIC_PAST_DAYS = 30;
export const EVENTS_PUBLIC_FUTURE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

function validIsoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function offsetIsoDay(day, offset) {
  if (!validIsoDay(day)) throw new Error(`Invalid events window day: ${String(day)}`);
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + offset * DAY_MS).toISOString().slice(0, 10);
}

function eventDates(event) {
  const startDate = event?.startDate;
  const endDate = event?.endDate || startDate;
  if (!validIsoDay(startDate) || !validIsoDay(endDate)) {
    throw new Error(`Invalid event dates for split: ${String(event?.id ?? '(unknown id)')}`);
  }
  return { startDate, endDate };
}

function sourceSlug(event) {
  const fromId = typeof event?.id === 'string' ? event.id.split(':', 1)[0] : '';
  const raw = String(event?.sourceKey || fromId || 'sconosciuta').trim().toLowerCase();
  const slug = raw.replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  return slug || 'sconosciuta';
}

function groupForEvent(event, todayIso) {
  const { endDate } = eventDates(event);
  const archiveCutoff = offsetIsoDay(todayIso, -EVENTS_PUBLIC_PAST_DAYS);
  if (endDate < archiveCutoff) {
    return { key: `archivio:${endDate.slice(0, 4)}`, baseName: `archivio-${endDate.slice(0, 4)}` };
  }
  const source = sourceSlug(event);
  return { key: `attuali:${source}`, baseName: `attuali-${source}` };
}

function uniqueGroupNames(groups) {
  const used = new Map();
  for (const group of groups) {
    const prior = used.get(group.baseName);
    if (!prior) {
      used.set(group.baseName, group.key);
      continue;
    }
    if (prior === group.key) continue;
    const suffix = createHash('sha256').update(group.key).digest('hex').slice(0, 8);
    group.baseName = `${group.baseName}-${suffix}`;
    used.set(group.baseName, group.key);
  }
}

function serializedDatasetHeaderBytes() {
  return Buffer.byteLength(serializeEventsDataset({ schemaVersion: 1, events: [] }), 'utf8') - 2;
}

function measuredRowsBytes(rowBytes, rowCount) {
  if (rowCount === 0) return serializedDatasetHeaderBytes() + 2;
  return serializedDatasetHeaderBytes() + 10 + rowBytes + (rowCount - 1) * 6;
}

function splitGroup(group, maxBytes) {
  const chunks = [];
  let events = [];
  let order = [];
  let rowBytes = 0;
  const rowByteSizes = group.events.map(({ event }) => Buffer.byteLength(JSON.stringify(event) ?? 'null', 'utf8'));

  for (const [index, item] of group.events.entries()) {
    const nextCount = events.length + 1;
    const nextBytes = rowBytes + rowByteSizes[index];
    if (measuredRowsBytes(nextBytes, nextCount) > maxBytes && events.length > 0) {
      chunks.push({ events, order });
      events = [];
      order = [];
      rowBytes = 0;
    }
    if (measuredRowsBytes(rowByteSizes[index], 1) > maxBytes) {
      throw new Error(`Event ${String(item.event?.id ?? '(unknown id)')} exceeds the ${maxBytes}-byte events part limit`);
    }
    events.push(item.event);
    order.push(item.order);
    rowBytes += rowByteSizes[index];
  }
  if (events.length > 0) chunks.push({ events, order });
  return chunks;
}

/** Group files by archive year/current source and retain global order in the index. */
export function splitEventsDataset(dataset, { todayIso = new Date().toISOString().slice(0, 10), maxBytes = EVENTS_PART_MAX_BYTES } = {}) {
  if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset) || !Array.isArray(dataset.events)) {
    throw new Error('Cannot split events dataset without an events array');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Events part maxBytes must be a positive integer');
  if (!validIsoDay(todayIso)) throw new Error(`Invalid events split day: ${String(todayIso)}`);

  const groupsByKey = new Map();
  for (const [order, event] of dataset.events.entries()) {
    const descriptor = groupForEvent(event, todayIso);
    let group = groupsByKey.get(descriptor.key);
    if (!group) {
      group = { ...descriptor, events: [] };
      groupsByKey.set(descriptor.key, group);
    }
    group.events.push({ event, order });
  }
  const groups = [...groupsByKey.values()].sort((left, right) => (
    left.baseName.localeCompare(right.baseName) || left.key.localeCompare(right.key)
  ));
  uniqueGroupNames(groups);

  const parts = [];
  const files = [];
  for (const group of groups) {
    const chunks = splitGroup(group, maxBytes);
    for (const [chunkIndex, chunk] of chunks.entries()) {
      const suffix = chunkIndex === 0 ? '' : `-${chunkIndex + 1}`;
      const relativePath = `events-parti/${group.baseName}${suffix}.json`;
      const serialized = serializeEventsDataset({ schemaVersion: 1, events: chunk.events });
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (bytes > maxBytes) throw new Error(`Serialized events part ${relativePath} is ${bytes} bytes and exceeds ${maxBytes}`);
      parts.push({ path: relativePath, count: chunk.events.length, order: chunk.order });
      files.push({ path: relativePath, serialized, bytes });
    }
  }

  const { events, parts: _priorParts, ...metadata } = dataset;
  return { index: { ...metadata, totalEvents: events.length, parts }, files };
}

/**
 * Size of the whole dataset, index and parts together, and why it cannot be
 * read when it cannot (`loadEventsDataset` refuses it for the same reasons).
 * Splitting moves bytes from the index to the parts, and an event that ends
 * moves from one part to another: only the total says whether data was lost.
 *
 * @param {string} raw text of data/events.json
 * @param {(relativePath: string) => string|null} readPart text of a part, by its path in the index
 * @returns {{ bytes: number, broken: string|null }}
 */
export function measureEventsDataset(raw, readPart) {
  let bytes = Buffer.byteLength(raw, 'utf8');
  let broken = null;
  const parse = (text, label) => {
    try {
      return JSON.parse(text);
    } catch {
      broken ??= `${label} is not valid JSON`;
      return null;
    }
  };
  const index = parse(raw, 'the events index');
  if (!Array.isArray(index?.parts)) {
    if (!Array.isArray(index?.events)) broken ??= 'data/events.json holds neither events nor parts';
    return { bytes, broken };
  }
  let total = 0;
  const seen = new Set();
  for (const part of index.parts) {
    // Listed twice, a part would stand in for one that is missing: same total, fewer events.
    if (typeof part?.path !== 'string' || seen.has(part.path)) {
      broken ??= seen.has(part?.path) ? `the events index lists ${part.path} twice` : 'the events index lists a part without path';
      continue;
    }
    seen.add(part.path);
    const text = readPart(part.path);
    if (text === null) {
      broken ??= `${part.path} is missing`;
      continue;
    }
    bytes += Buffer.byteLength(text, 'utf8');
    const events = parse(text, part.path)?.events;
    if (!Array.isArray(events)) broken ??= `${part.path} holds no events array`;
    else if (events.length !== part.count) broken ??= `${part.path} holds ${events.length} events, the index says ${part.count}`;
    total += part.count;
  }
  if (total !== index.totalEvents) broken ??= `the parts hold ${total} events, the index says ${index.totalEvents}`;
  const positions = index.parts.flatMap((part) => part?.order ?? []);
  if (positions.length > 0 && (positions.length !== total || new Set(positions).size !== total)) {
    broken ??= 'the events index gives two events the same position';
  }
  return { bytes, broken };
}

/** Monolithic public projection consumed by the corpus weekend digest over HTTP. */
export function createPublicEventsDataset(dataset, todayIso = new Date().toISOString().slice(0, 10)) {
  if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset) || !Array.isArray(dataset.events)) {
    throw new Error('Cannot create public events dataset without an events array');
  }
  const from = offsetIsoDay(todayIso, -EVENTS_PUBLIC_PAST_DAYS);
  const through = offsetIsoDay(todayIso, EVENTS_PUBLIC_FUTURE_DAYS);
  const events = withoutSportsDays(dataset.events).filter((event) => {
    const { startDate, endDate } = eventDates(event);
    return endDate >= from && startDate <= through;
  });
  const { events: _events, parts: _parts, ...metadata } = dataset;
  return { ...metadata, totalEvents: events.length, events };
}

function writeAtomically(file, text) {
  const temp = `${file}.tmp-${process.pid}`;
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    writeFileSync(temp, text, 'utf8');
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Write generated part files first, then atomically switch the index. */
export function writeEventsDatasetParts(datasetPath, dataset, options = {}) {
  const { index, files } = splitEventsDataset(dataset, options);
  const dataDir = path.dirname(path.resolve(datasetPath));
  const partsDir = path.join(dataDir, 'events-parti');
  mkdirSync(partsDir, { recursive: true });

  const retained = new Set();
  for (const file of files) {
    const target = path.join(dataDir, ...file.path.split('/'));
    writeAtomically(target, file.serialized);
    retained.add(path.resolve(target));
  }
  writeAtomically(path.resolve(datasetPath), serializeEventsDataset(index));

  for (const entry of readdirSync(partsDir, { withFileTypes: true })) {
    const file = path.join(partsDir, entry.name);
    if (entry.isFile() && !retained.has(path.resolve(file))) rmSync(file, { force: true });
  }
  return { index, files };
}
