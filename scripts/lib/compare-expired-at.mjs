/**
 * Compare two `expiredAt` values chronologically. Mirrors the sign
 * convention of `String.prototype.localeCompare` (negative: `a` earlier,
 * positive: `a` later, 0: equal or both unparseable) but parses each value
 * as a date first, so records whose `expiredAt` isn't strictly
 * ISO-comparable as a string (legacy format, different length/precision)
 * still sort by actual recency instead of lexicographic order. A value that
 * parses is treated as later than one that doesn't.
 */
function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

const MAX_PARSED_TIMESTAMP_CACHE = 200_000;
const parsedTimestampCache = new Map();

function parseCachedTimestamp(value) {
  const key = String(value || '');
  let time = parsedTimestampCache.get(key);
  if (time === undefined) {
    time = Date.parse(key);
    if (parsedTimestampCache.size >= MAX_PARSED_TIMESTAMP_CACHE) {
      parsedTimestampCache.clear();
    }
    parsedTimestampCache.set(key, time);
  }
  return time;
}

export function compareExpiredAt(a, b) {
  if (a === b) return 0;
  const aTime = parseCachedTimestamp(a);
  const bTime = parseCachedTimestamp(b);
  const aValid = Number.isFinite(aTime);
  const bValid = Number.isFinite(bTime);
  if (aValid && bValid) return aTime - bTime;
  if (aValid !== bValid) return aValid ? 1 : -1;
  return compareCodeUnits(String(a || ''), String(b || ''));
}
