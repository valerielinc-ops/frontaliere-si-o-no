import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';

// V8 refuses to materialize a single string larger than this value. Keep the
// normal path byte-for-byte identical, and only switch to item-wise parsing
// for the assembled jobs array once the file crosses the limit.
export const DEFAULT_JSON_STRING_LIMIT = 0x1fffffe8;
const READ_CHUNK_BYTES = 1024 * 1024;

const QUOTE = 0x22;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_ARRAY = 0x5b;
const BACKSLASH = 0x5c;
const CLOSE_ARRAY = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;
const EOF = -1;

/**
 * Byte cursor over a JSON document that never holds more than the value being
 * read plus one chunk.
 *
 * It only finds where a value ends; `JSON.parse` stays the judge of every byte
 * inside it. That split is what makes the scan safe: strings are skipped with
 * their escapes, so on a valid document the brackets balance exactly at the end
 * of the value, and on a broken one the slice handed to `JSON.parse` is not a
 * JSON value and throws. Everything between two values (separators, whitespace,
 * the end of the file) is checked here byte by byte, a BOM included.
 *
 * The structural bytes are all ASCII, and no byte of a multi-byte UTF-8 sequence
 * is, so scanning undecoded bytes cannot mistake text for structure, and a slice
 * never cuts a character in half whatever the chunk boundaries are.
 *
 * `read(target, offset, length)` copies at most `length` bytes into `target` and
 * returns how many it copied, 0 at the end of the input.
 */
function createByteReader(read, { maxItemBytes = DEFAULT_JSON_STRING_LIMIT, sizeHint = Infinity } = {}) {
  const chunkBytes = Math.max(1, Math.min(READ_CHUNK_BYTES, sizeHint));
  let buffer = Buffer.allocUnsafe(chunkBytes);
  // `buffer` limited to the bytes actually read: the rest is uninitialized.
  let data = buffer.subarray(0, 0);
  let cursor = 0;
  // First byte of the value being read, or -1 between values.
  let start = -1;

  const fill = () => {
    const keepFrom = start === -1 ? cursor : start;
    const kept = data.length - keepFrom;
    if (kept > maxItemBytes) {
      throw new SyntaxError('large JSON value exceeds the inline parser limit');
    }
    if (buffer.length - kept < chunkBytes) {
      const grown = Buffer.allocUnsafe(Math.max(buffer.length * 2, kept + chunkBytes));
      data.copy(grown, 0, keepFrom);
      buffer = grown;
    } else if (keepFrom > 0) {
      data.copy(buffer, 0, keepFrom);
    }
    cursor -= keepFrom;
    if (start !== -1) start = 0;
    const bytesRead = read(buffer, kept, buffer.length - kept);
    data = buffer.subarray(0, kept + bytesRead);
    return bytesRead > 0;
  };

  const peek = () => {
    while (cursor >= data.length) {
      if (!fill()) return EOF;
    }
    return data[cursor];
  };

  const next = (message) => {
    const byte = peek();
    if (byte === EOF) throw new SyntaxError(message);
    cursor += 1;
    return byte;
  };

  const skipWhitespace = () => {
    while (true) {
      const byte = peek();
      if (byte !== 0x20 && byte !== 0x0a && byte !== 0x0d && byte !== 0x09) return;
      cursor += 1;
    }
  };

  // Moves past the closing quote of the string whose opening quote was already
  // consumed. A quote closes the string when an even number of backslashes
  // precedes it; the run cannot leave the value, which starts with a quote or a
  // bracket and is kept whole in the buffer.
  const skipString = () => {
    while (true) {
      const quote = data.indexOf(QUOTE, cursor);
      if (quote === -1) {
        cursor = data.length;
        if (!fill()) throw new SyntaxError('unterminated JSON string');
        continue;
      }
      let beforeRun = quote - 1;
      while (data[beforeRun] === BACKSLASH) beforeRun -= 1;
      cursor = quote + 1;
      if ((quote - 1 - beforeRun) % 2 === 0) return;
    }
  };

  const skipContainer = () => {
    let depth = 1;
    while (true) {
      while (cursor < data.length) {
        const byte = data[cursor];
        cursor += 1;
        if (byte === QUOTE) {
          skipString();
        } else if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) {
          depth += 1;
        } else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) {
          depth -= 1;
          if (depth === 0) return;
        }
      }
      if (!fill()) throw new SyntaxError('unterminated large JSON value');
    }
  };

  const skipPrimitive = () => {
    while (true) {
      const byte = peek();
      if (byte === EOF || byte === COMMA || byte === CLOSE_ARRAY || byte === CLOSE_OBJECT) return;
      cursor += 1;
    }
  };

  return {
    peek,
    next,
    skipWhitespace,
    /** Parse the value starting at the cursor, which must be on its first byte. */
    parseValue() {
      start = cursor;
      const first = data[cursor];
      if (first === QUOTE) {
        cursor += 1;
        skipString();
      } else if (first === OPEN_OBJECT || first === OPEN_ARRAY) {
        cursor += 1;
        skipContainer();
      } else {
        skipPrimitive();
      }
      const bytes = data.subarray(start, cursor);
      start = -1;
      if (bytes.length > maxItemBytes) {
        throw new SyntaxError('large JSON value exceeds the inline parser limit');
      }
      // Buffer#toString would replace a broken sequence with U+FFFD and hand a
      // different text to the caller.
      if (!isUtf8(bytes)) throw new SyntaxError('large JSON input is not valid UTF-8');
      return JSON.parse(bytes.toString('utf8'));
    },
  };
}

/** Items of the array whose opening bracket was already consumed. */
function* iterateArrayAfterOpen(reader) {
  reader.skipWhitespace();
  if (reader.peek() === CLOSE_ARRAY) {
    reader.next();
    return;
  }

  while (true) {
    reader.skipWhitespace();
    const first = reader.peek();
    if (first === EOF) throw new SyntaxError('unterminated large JSON array');
    if (first !== OPEN_OBJECT && first !== OPEN_ARRAY) {
      throw new SyntaxError('large JSON array items must be objects or arrays');
    }
    yield reader.parseValue();

    reader.skipWhitespace();
    const separator = reader.next('unterminated large JSON array');
    if (separator === CLOSE_ARRAY) return;
    if (separator !== COMMA) {
      throw new SyntaxError('expected a comma or closing JSON array bracket');
    }
    reader.skipWhitespace();
    if (reader.peek() === CLOSE_ARRAY) {
      throw new SyntaxError('expected a JSON array item after comma');
    }
  }
}

/**
 * Items of the `jobs` array of the object whose opening brace was already
 * consumed. The other fields are validated and handed to `onField`; `jobs` is
 * announced with `undefined` when its array opens, so a caller can keep the
 * order of the keys.
 */
function* iterateJobsObjectAfterOpen(reader, onField = () => {}) {
  let sawJobs = false;
  reader.skipWhitespace();
  if (reader.peek() === CLOSE_OBJECT) {
    throw new SyntaxError('large JSON object must contain a jobs array');
  }

  while (true) {
    reader.skipWhitespace();
    if (reader.peek() !== QUOTE) throw new SyntaxError('large JSON object key must be a string');
    const key = reader.parseValue();
    reader.skipWhitespace();
    if (reader.next('expected a colon after large JSON object key') !== COLON) {
      throw new SyntaxError('expected a colon after large JSON object key');
    }
    reader.skipWhitespace();
    const first = reader.peek();
    if (first === EOF) throw new SyntaxError('missing large JSON object value');
    if (key === 'jobs') {
      if (first !== OPEN_ARRAY) {
        throw new SyntaxError('large JSON object jobs value must be an array');
      }
      if (sawJobs) throw new SyntaxError('duplicate jobs key in large JSON object');
      sawJobs = true;
      reader.next();
      onField(key, undefined);
      yield* iterateArrayAfterOpen(reader);
    } else {
      onField(key, reader.parseValue());
    }

    reader.skipWhitespace();
    const separator = reader.next('unterminated large JSON object');
    if (separator === CLOSE_OBJECT) break;
    if (separator !== COMMA) throw new SyntaxError('expected a comma or closing JSON object bracket');
    reader.skipWhitespace();
    if (reader.peek() === CLOSE_OBJECT) throw new SyntaxError('trailing comma in large JSON object');
  }

  if (!sawJobs) throw new SyntaxError('large JSON object must contain a jobs array');
}

function expectEnd(reader, message) {
  reader.skipWhitespace();
  if (reader.peek() !== EOF) throw new SyntaxError(message);
}

/** Copies text chunks as UTF-8, joining a surrogate pair split between two of them. */
function readFromTextChunks(chunks) {
  const iterator = chunks[Symbol.iterator]();
  let pending = Buffer.alloc(0);
  let highSurrogate = '';
  let done = false;

  return (target, offset, length) => {
    while (pending.length === 0 && !done) {
      const next = iterator.next();
      let text = highSurrogate;
      highSurrogate = '';
      if (next.done) {
        done = true;
      } else {
        text += String(next.value);
        if (/[\uD800-\uDBFF]$/.test(text)) {
          highSurrogate = text.slice(-1);
          text = text.slice(0, -1);
        }
      }
      // UTF-8 has no lone surrogates: encoding one would change the text.
      if (!text.isWellFormed()) throw new SyntaxError('large JSON input is not valid Unicode');
      pending = Buffer.from(text, 'utf8');
    }
    const copied = pending.copy(target, offset, 0, length);
    pending = pending.subarray(copied);
    return copied;
  };
}

/**
 * Parse a top-level JSON array without ever concatenating the whole file.
 * Each array item is still parsed as one JSON value, which keeps the parser
 * bounded by the largest individual job record.
 */
export function parseLargeJsonArray(chunks) {
  const reader = createByteReader(readFromTextChunks(chunks));
  reader.skipWhitespace();
  if (reader.next('large JSON input must be a top-level array') !== OPEN_ARRAY) {
    throw new SyntaxError('large JSON input must be a top-level array');
  }
  const items = [...iterateArrayAfterOpen(reader)];
  expectEnd(reader, 'unexpected data after JSON array');
  return items;
}

/** Reader over an open file; the caller owns the descriptor. */
function createFileReader(fd, size, maxItemBytes) {
  let position = 0;
  const read = (target, offset, length) => {
    const bytesRead = fs.readSync(fd, target, offset, length, position);
    position += bytesRead;
    return bytesRead;
  };
  return createByteReader(read, { maxItemBytes, sizeHint: size });
}

/**
 * Iterate a top-level JSON array without retaining the complete parsed array.
 * This is the safe reader for auxiliary build plugins that only need to
 * aggregate a few fields from the jobs corpus.
 */
export function* iterateJsonArrayFile(
  filePath,
  // This API promises item-wise retention. Keep the inline fast path opt-in:
  // data/jobs.json can be below V8's string limit while its parsed object graph
  // is still large enough to overlap the SEO build peak.
  { maxInlineBytes = 0, maxItemBytes = DEFAULT_JSON_STRING_LIMIT } = {},
) {
  const { size } = fs.statSync(filePath);
  if (size <= maxInlineBytes) {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed)) {
      throw new SyntaxError('JSON input must be a top-level array');
    }
    yield* parsed;
    return;
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const reader = createFileReader(fd, size, maxItemBytes);
    reader.skipWhitespace();
    const first = reader.next('large JSON input must be an array or a jobs wrapper object');
    if (first === OPEN_ARRAY) {
      yield* iterateArrayAfterOpen(reader);
    } else if (first === OPEN_OBJECT) {
      yield* iterateJobsObjectAfterOpen(reader);
    } else {
      throw new SyntaxError('large JSON input must be an array or a jobs wrapper object');
    }
    expectEnd(reader, first === OPEN_ARRAY
      ? 'unexpected data after JSON array'
      : 'unexpected data after large JSON object');
  } finally {
    // Runs also when a consumer exits early or an item is malformed, so the
    // descriptor is closed immediately.
    fs.closeSync(fd);
  }
}

/**
 * Read JSON normally until the runtime string limit would be exceeded, then
 * parse a large top-level jobs array (optionally inside a `{ jobs: [...] }`
 * wrapper) item by item.
 */
export function readJsonFile(filePath, { maxInlineBytes = DEFAULT_JSON_STRING_LIMIT } = {}) {
  const { size } = fs.statSync(filePath);
  if (size <= maxInlineBytes) return JSON.parse(fs.readFileSync(filePath, 'utf8'));

  const fd = fs.openSync(filePath, 'r');
  try {
    const reader = createFileReader(fd, size, DEFAULT_JSON_STRING_LIMIT);
    reader.skipWhitespace();
    const first = reader.next('empty large JSON input');
    if (first === OPEN_ARRAY) {
      const items = [...iterateArrayAfterOpen(reader)];
      expectEnd(reader, 'unexpected data after JSON array');
      return items;
    }
    if (first !== OPEN_OBJECT) {
      throw new SyntaxError('large JSON input must be an array or a jobs wrapper object');
    }
    const result = {};
    const jobs = [];
    const setField = (key, value) => {
      // Same own property JSON.parse would create, also for `__proto__`, which
      // a plain assignment turns into the prototype of the result.
      Object.defineProperty(result, key, {
        value: key === 'jobs' ? jobs : value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    };
    for (const job of iterateJobsObjectAfterOpen(reader, setField)) jobs.push(job);
    expectEnd(reader, 'unexpected data after large JSON object');
    return result;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The jobs of a parsed dataset: the array itself, or the `jobs` array of the
 * `{ jobs: [...] }` envelope. Anything else (`{}`, null, a number, an object whose
 * `jobs` is not an array) throws: a wrong shape is not "no jobs", and reading it as
 * empty would commit/publish an empty corpus. Same contract as
 * `jobsFromParsedDataset` in build-plugins/shared/readJobsDatasetStrict.ts.
 */
export function jobsArrayFromParsed(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.jobs)) return parsed.jobs;
  const shape = parsed === null ? 'null' : typeof parsed === 'object' ? 'object without a `jobs` array' : typeof parsed;
  throw new Error(`expected a JSON array or { jobs: [...] }, got ${shape}`);
}
