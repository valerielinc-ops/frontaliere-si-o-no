import fs from 'node:fs';
import { iterateJsonArrayFile } from './read-large-json.mjs';

const READ_CHUNK_BYTES = 1024 * 1024;

/**
 * Read a top-level JSON array of records without materializing the entire file
 * as one JavaScript string. The scan is the one in read-large-json.mjs; this
 * wrapper only refuses the `{ jobs: [...] }` envelope that reader also accepts.
 *
 * @param {string} filePath
 * @param {{collect?: boolean, onItem?: (item: unknown, index: number) => void}} [options]
 * @returns {unknown[] | number} Parsed items, or the item count when collect=false.
 */
export function readJsonArrayFile(filePath, { collect = true, onItem } = {}) {
  if (!hasTopLevelJsonArray(filePath)) {
    throw new SyntaxError(`expected a top-level JSON array: ${filePath}`);
  }
  const items = collect ? [] : null;
  let count = 0;
  for (const value of iterateJsonArrayFile(filePath)) {
    if (collect) items.push(value);
    onItem?.(value, count);
    count += 1;
  }
  return collect ? items : count;
}

/** Return whether the first non-whitespace byte is the JSON array opener. */
export function hasTopLevelJsonArray(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      for (let index = 0; index < bytesRead; index += 1) {
        const byte = buffer[index];
        if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
        return byte === 0x5b;
      }
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}
