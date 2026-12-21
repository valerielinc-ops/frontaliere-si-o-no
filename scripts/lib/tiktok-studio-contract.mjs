// Bounded, owner-only observations. Studio's per-video figures are cumulative
// to snapshotAt; windowHours describes the video's age bucket, not an API range.
export const TIKTOK_STUDIO_RECENT_LIMIT = 10;
export const TIKTOK_STUDIO_TERM_LIMIT = 10;
export const TIKTOK_STUDIO_MAX_ROWS = 240;
export const TIKTOK_STUDIO_RETENTION_DAYS = 30;
export const TIKTOK_STUDIO_AGE_WINDOWS = Object.freeze([24, 72, 168]);
export const TIKTOK_STUDIO_TRAFFIC_SOURCES = Object.freeze([
  'forYou', 'search', 'personalProfile', 'following', 'sound', 'directMessages', 'other',
]);

const HOUR_MS = 3_600_000;
const METRIC_LIMITS = Object.freeze({
  views: Number.MAX_SAFE_INTEGER,
  averageWatchTimeMs: Number.MAX_SAFE_INTEGER,
  totalWatchTimeMs: Number.MAX_SAFE_INTEGER,
  completionBasisPoints: 10_000,
  newFollowers: Number.MAX_SAFE_INTEGER,
});
const hasPrivatePattern = /@|https?:\/\/|www\.|\b(?:\d[\s().+-]*){7,}\b/iu;
const controlCharacter = /[\u0000-\u001f\u007f-\u009f]/u;

function record(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function validAmount(value, limit) {
  return Number.isSafeInteger(value) && value >= 0 && value <= limit;
}

export function tiktokStudioAgeWindow(publishedAt, snapshotAt) {
  const ageHours = (Date.parse(snapshotAt) - Date.parse(publishedAt)) / HOUR_MS;
  return TIKTOK_STUDIO_AGE_WINDOWS.find((hours) => ageHours <= hours) ?? null;
}

export function tiktokStudioSearchTerm(value) {
  if (typeof value !== 'string' || controlCharacter.test(value) || hasPrivatePattern.test(value)) return null;
  const text = Array.from(value.normalize('NFC').trim().replace(/\s+/gu, ' ')).slice(0, 80).join('');
  return text || null;
}

export function tiktokStudioSnapshotKey(row) {
  return `${row.videoId}:${row.windowHours ?? 'later'}`;
}

export function validateTikTokStudioSnapshots(rows, nowMs, maxRows = TIKTOK_STUDIO_MAX_ROWS) {
  if (!Array.isArray(rows) || rows.length > maxRows) throw new Error('invalid TikTok Studio snapshots array');
  const seen = new Set();
  for (const [index, row] of rows.entries()) {
    const publishedMs = Date.parse(row?.publishedAt);
    const snapshotMs = Date.parse(row?.snapshotAt);
    if (!record(row) || Object.keys(row).some((key) => ![
      'videoId', 'publishedAt', 'snapshotAt', 'windowHours', 'metrics', 'trafficBasisPoints', 'trafficUpperBoundsBasisPoints', 'searchQueries',
    ].includes(key)) || typeof row.videoId !== 'string' || !/^\d{15,24}$/u.test(row.videoId)
      || !Number.isFinite(publishedMs) || !Number.isFinite(snapshotMs)
      || publishedMs > snapshotMs || snapshotMs > nowMs
      || row.publishedAt !== new Date(publishedMs).toISOString()
      || row.snapshotAt !== new Date(snapshotMs).toISOString()
      || row.windowHours !== tiktokStudioAgeWindow(row.publishedAt, row.snapshotAt)
      || !record(row.metrics) || Object.keys(row.metrics).length !== Object.keys(METRIC_LIMITS).length
      || Object.entries(METRIC_LIMITS).some(([key, limit]) => row.metrics[key] !== null && !validAmount(row.metrics[key], limit))
      || (row.trafficBasisPoints !== null && (!record(row.trafficBasisPoints) || !Object.keys(row.trafficBasisPoints).length
        || Object.entries(row.trafficBasisPoints).some(([key, value]) => (
          !TIKTOK_STUDIO_TRAFFIC_SOURCES.includes(key) || !validAmount(value, 10_000)
        ))))
      || (row.trafficUpperBoundsBasisPoints !== undefined && (
        !record(row.trafficUpperBoundsBasisPoints) || !Object.keys(row.trafficUpperBoundsBasisPoints).length
        || Object.entries(row.trafficUpperBoundsBasisPoints).some(([key, value]) => (
          !TIKTOK_STUDIO_TRAFFIC_SOURCES.includes(key) || !validAmount(value, 10_000)
          || value === 0 || Object.hasOwn(row.trafficBasisPoints ?? {}, key)
        ))))
      || (row.searchQueries !== null && (!Array.isArray(row.searchQueries) || row.searchQueries.length > TIKTOK_STUDIO_TERM_LIMIT
        || new Set(row.searchQueries.map((term) => term?.query)).size !== row.searchQueries.length
        || row.searchQueries.some((term) => !record(term) || Object.keys(term).length !== 2
          || !term.query || tiktokStudioSearchTerm(term.query) !== term.query
          || (term.basisPoints !== null && !validAmount(term.basisPoints, 10_000)))))
      || seen.has(tiktokStudioSnapshotKey(row))) {
      throw new Error(`invalid TikTok Studio snapshot at index ${index}`);
    }
    seen.add(tiktokStudioSnapshotKey(row));
  }
}
