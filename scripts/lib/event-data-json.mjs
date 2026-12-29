import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

function serializeDocument(document, compactFields) {
  const fields = Object.entries(document).map(([key, value]) => {
    const formatted = Object.hasOwn(compactFields, key)
      ? compactFields[key](value)
      : JSON.stringify(value, null, 2)?.replaceAll('\n', '\n  ');
    return formatted === undefined ? undefined : `  ${JSON.stringify(key)}: ${formatted}`;
  }).filter((field) => field !== undefined);
  return `{\n${fields.join(',\n')}\n}\n`;
}

function serializeRows(rows, open, close) {
  return rows.length === 0 ? open + close : `${open}\n    ${rows.join(',\n    ')}\n  ${close}`;
}

export function serializeEventsDataset(dataset) {
  return serializeDocument(dataset, {
    events: (events) => serializeRows(events.map((event) => JSON.stringify(event) ?? 'null'), '[', ']'),
  });
}

function serializeEntryMap(entries) {
  const rows = Object.entries(entries).flatMap(([key, entry]) => {
    const json = JSON.stringify(entry);
    return json === undefined ? [] : [`${JSON.stringify(key)}:${json}`];
  });
  return serializeRows(rows, '{', '}');
}

export function serializeEventRewriteArchive(archive) {
  return serializeDocument(archive, { entries: serializeEntryMap, rejections: serializeEntryMap });
}

export function assertEventDataGitSize(json, label) {
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > 95_000_000) {
    throw new Error(`[event-data] ${label} is ${bytes} bytes and exceeds the 95 MB Git file limit`);
  }
  if (bytes >= 80_000_000) {
    console.warn(`[event-data] ${label} is ${bytes} bytes (80 MB warning threshold)`);
  }
}

// GitHub rejects blobs of 100 MB: past that the whole events workflow stops
// publishing. The crawlers add no new row past the ceiling below, whatever their
// own caps say.
export const EVENTS_JSON_CEILING_BYTES = 85_000_000;
// Measured 2026-12-28: 2.75 kB per MySwitzerland row in data/events.json.
export const EVENTS_JSON_BYTES_PER_NEW_ROW = 3_000;

/**
 * Size of the heaviest single file that new rows still grow. With one
 * data/events.json that is the dataset itself; once it is an index, its parts
 * are split at a fixed size by the assembler and two files are left without a
 * cap: the source slice and the public copy. Undefined when the dataset or the
 * slice cannot be measured.
 */
export function growingEventsBlobBytes({ datasetPath, slicePath }) {
  const bytesOf = (file) => statSync(file, { throwIfNoEntry: false })?.size;
  const datasetBytes = bytesOf(datasetPath);
  if (datasetBytes === undefined) return undefined;
  if (!Array.isArray(JSON.parse(readFileSync(datasetPath, 'utf8'))?.parts)) return datasetBytes;
  const sliceBytes = bytesOf(slicePath);
  if (sliceBytes === undefined) return undefined;
  const publicBytes = bytesOf(path.join(path.dirname(datasetPath), '..', 'public', 'data', 'events.json')) ?? 0;
  return Math.max(datasetBytes, sliceBytes, publicBytes);
}

/** New rows that still fit in that file; none when its size is unknown. */
export function newRowsFittingEventsJson(publishedBytes) {
  if (!Number.isFinite(publishedBytes)) return 0;
  return Math.max(0, Math.floor((EVENTS_JSON_CEILING_BYTES - publishedBytes) / EVENTS_JSON_BYTES_PER_NEW_ROW));
}
