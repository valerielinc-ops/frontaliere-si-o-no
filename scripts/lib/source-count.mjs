/**
 * Parse a source-declared row count without JavaScript's boolean coercion
 * (`Number(false) === 0`), which could turn malformed metadata into authority
 * to retire a stored crawler slice.
 *
 * Accept only safe, non-negative integer numbers or digit-only strings.
 * Return null for every other source shape.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseNonNegativeSourceCount(value) {
  let parsed;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value)) {
    parsed = Number(value);
  } else {
    return null;
  }

  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
