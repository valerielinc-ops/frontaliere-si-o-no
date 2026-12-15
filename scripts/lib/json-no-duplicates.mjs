function assertNoDuplicateJsonKeys(source) {
  let offset = 0;
  const skipWhitespace = () => {
    while (offset < source.length && /[\u0009\u000a\u000d\u0020]/.test(source[offset])) offset += 1;
  };
  const readString = () => {
    const start = offset;
    offset += 1;
    while (offset < source.length) {
      const character = source[offset];
      if (character === '"') {
        offset += 1;
        return source.slice(start, offset);
      }
      if (character === '\\') offset += 1;
      offset += 1;
    }
    throw new Error('unterminated JSON string');
  };
  const parseValue = (depth) => {
    if (depth > 128) throw new Error('JSON nesting is too deep');
    skipWhitespace();
    const character = source[offset];
    if (character === '"') {
      readString();
      return;
    }
    if (character === '{') {
      offset += 1;
      skipWhitespace();
      if (source[offset] === '}') {
        offset += 1;
        return;
      }
      const keys = new Set();
      while (offset < source.length) {
        skipWhitespace();
        if (source[offset] !== '"') throw new Error('object key is not a string');
        const key = JSON.parse(readString());
        if (keys.has(key)) throw new Error(`duplicate JSON object key ${JSON.stringify(key)}`);
        keys.add(key);
        skipWhitespace();
        if (source[offset] !== ':') throw new Error('object key has no value');
        offset += 1;
        parseValue(depth + 1);
        skipWhitespace();
        if (source[offset] === '}') {
          offset += 1;
          return;
        }
        if (source[offset] !== ',') throw new Error('object member separator is invalid');
        offset += 1;
      }
      throw new Error('unterminated JSON object');
    }
    if (character === '[') {
      offset += 1;
      skipWhitespace();
      if (source[offset] === ']') {
        offset += 1;
        return;
      }
      while (offset < source.length) {
        parseValue(depth + 1);
        skipWhitespace();
        if (source[offset] === ']') {
          offset += 1;
          return;
        }
        if (source[offset] !== ',') throw new Error('array item separator is invalid');
        offset += 1;
      }
      throw new Error('unterminated JSON array');
    }
    const rest = source.slice(offset);
    const literal = /^(?:true|false|null)/.exec(rest);
    if (literal) {
      offset += literal[0].length;
      return;
    }
    const number = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(rest);
    if (number) {
      offset += number[0].length;
      return;
    }
    throw new Error('invalid JSON value');
  };

  parseValue(0);
  skipWhitespace();
  if (offset !== source.length) throw new Error('trailing JSON content');
}

/** Parse a JSON publication input without losing conflicting keys.
 * @param {string} source
 * @param {string} label
 * @returns {unknown}
 */
export function parseJsonNoDuplicates(source, label) {
  try {
    assertNoDuplicateJsonKeys(source);
    return JSON.parse(source);
  } catch (error) {
    throw new Error(`${label} is invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}
