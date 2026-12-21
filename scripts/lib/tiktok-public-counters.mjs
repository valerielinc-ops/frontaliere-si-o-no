const ACCOUNT = 'frontaliereticino';
const ORIGIN = 'https://www.tiktok.com';
const PROFILE = `${ORIGIN}/@${ACCOUNT}`;
const HOUR = 3_600_000;
const METRICS = Object.freeze({
  views: 'playCount', likes: 'diggCount', comments: 'commentCount',
  shares: 'shareCount', saves: 'collectCount',
});
export const TIKTOK_PUBLIC_COUNTERS_FLAG = 'TIKTOK_PUBLIC_COUNTERS_APPROVED';
const videoId = (value) => typeof value === 'string' && /^\d{15,24}$/u.test(value);

export function publicCounterWindow(publishedAt, snapshotAt) {
  const age = (Date.parse(snapshotAt) - Date.parse(publishedAt)) / HOUR;
  return [48, 168].find((target) => age >= target && age < target + 24) ?? null;
}

function exactCount(value) {
  if (typeof value === 'string' && /^\d+$/u.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function parsePublicTikTokVideo(html, id) {
  if (!videoId(id)) return null;
  const payload = html.match(/<script\b[^>]*\bid=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/iu)?.[1];
  if (!payload) return null;
  let item;
  try {
    item = JSON.parse(payload)?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
  } catch {
    return null;
  }
  if (item?.id !== id || item?.author?.uniqueId?.toLowerCase() !== ACCOUNT || item.privateItem === true) return null;
  const createTime = exactCount(item.createTime);
  if (createTime === null || createTime < 1 || createTime > 4_102_444_800) return null;
  const metrics = {};
  const censored = [];
  for (const [metric, remoteKey] of Object.entries(METRICS)) {
    const value = item.statsV2?.[remoteKey] ?? item.stats?.[remoteKey];
    const count = exactCount(value);
    if (count !== null) metrics[metric] = count;
    else if (typeof value === 'string' && /^(?:<\s*\d+|\d+(?:[.,]\d+)?[KMB])$/iu.test(value.trim())) censored.push(metric);
  }
  return { videoId: id, publishedAt: new Date(createTime * 1000).toISOString(), metrics, censored };
}

function ownedProfileLinks(html) {
  return [...new Set(Array.from(html.matchAll(/(?:^|["'\s])(?:https:\/\/www\.tiktok\.com)?\/@frontaliereticino\/video\/(\d{15,24})(?=["'?#/\s])/giu), (match) => match[1]))];
}

async function getPublicPage(fetchImpl, url) {
  const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return null;
  const html = await response.text();
  if (html.length > 2_000_000) return null;
  return html;
}

export async function collectPublicTikTokCounters(studioRows, { fetchImpl = fetch, now = () => new Date() } = {}) {
  const profile = await getPublicPage(fetchImpl, PROFILE).catch(() => null);
  const candidateIds = new Set();
  const observedAt = now().toISOString();
  for (const row of studioRows) {
    const age = Date.parse(observedAt) - Date.parse(row.publishedAt);
    if (videoId(row.videoId) && age >= 0 && age < 14 * 24 * HOUR) candidateIds.add(row.videoId);
  }
  const profileIds = profile ? ownedProfileLinks(profile) : [];
  for (const id of profileIds) candidateIds.add(id);
  const additions = [];
  const knownVideos = new Map(studioRows.filter((row) => videoId(row.videoId)).map((row) => [row.videoId, row]));
  let failures = 0;
  for (const id of [...candidateIds].slice(0, 40)) {
    const known = knownVideos.get(id);
    if (known && !publicCounterWindow(known.publishedAt, now().toISOString())) continue;
    const html = await getPublicPage(fetchImpl, `${PROFILE}/video/${id}`).catch(() => null);
    const video = html ? parsePublicTikTokVideo(html, id) : null;
    if (!video) {
      failures += 1;
      continue;
    }
    const snapshotAt = now().toISOString();
    const windowHours = publicCounterWindow(video.publishedAt, snapshotAt);
    if (windowHours !== null) additions.push({ ...video, snapshotAt, windowHours });
  }
  return { additions, candidates: candidateIds.size, profileIds: profileIds.length, failures };
}

export function validatePublicTikTokCounters(rows, nowMs) {
  if (!Array.isArray(rows) || rows.length > 240) throw new Error('invalid TikTok public counter rows');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.videoId}:${row?.windowHours}`;
    if (!videoId(row?.videoId) || Object.keys(row).some((name) => ![
      'videoId', 'publishedAt', 'snapshotAt', 'windowHours', 'metrics', 'censored',
    ].includes(name)) || !Number.isFinite(Date.parse(row.snapshotAt)) || Date.parse(row.snapshotAt) > nowMs
      || row.windowHours == null || publicCounterWindow(row.publishedAt, row.snapshotAt) !== row.windowHours
      || !row.metrics || typeof row.metrics !== 'object' || Array.isArray(row.metrics)
      || Object.entries(row.metrics).some(([name, value]) => !Object.hasOwn(METRICS, name)
        || typeof value !== 'number' || exactCount(value) === null)
      || !Array.isArray(row.censored) || new Set(row.censored).size !== row.censored.length
      || row.censored.some((name) => !Object.hasOwn(METRICS, name) || Object.hasOwn(row.metrics, name))
      || seen.has(key)) {
      throw new Error('invalid TikTok public counter observation');
    }
    seen.add(key);
  }
}

export function mergePublicTikTokCounters(existing, additions, nowMs) {
  validatePublicTikTokCounters(existing, nowMs);
  validatePublicTikTokCounters(additions, nowMs);
  const rows = new Map();
  for (const row of [...existing, ...additions]) {
    if (Date.parse(row.publishedAt) < nowMs - 30 * 24 * HOUR) continue;
    const key = `${row.videoId}:${row.windowHours}`;
    const previous = rows.get(key);
    // Keep the measured observation with views nearest the target when both
    // exist. A partial observation must never overwrite previously read views.
    if (!previous || (Object.hasOwn(row.metrics, 'views') && !Object.hasOwn(previous.metrics, 'views'))
      || (Object.hasOwn(row.metrics, 'views') === Object.hasOwn(previous.metrics, 'views')
        && row.snapshotAt < previous.snapshotAt)) rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt)
    || a.videoId.localeCompare(b.videoId) || a.windowHours - b.windowHours).slice(-240);
}

export function publicTikTokWeeklyPanel({ counters = [], studio = [], ledger = [], asOf = new Date() }) {
  const nowMs = asOf.getTime();
  const visibleCounters = counters.filter((row) => Date.parse(row.snapshotAt) <= nowMs);
  const visibleStudio = studio.filter((row) => Date.parse(row.snapshotAt) <= nowMs);
  const known = new Map();
  for (const row of [...visibleStudio, ...visibleCounters]) {
    const age = nowMs - Date.parse(row.publishedAt);
    if (age >= 48 * HOUR && age < 14 * 24 * HOUR) known.set(row.videoId, row.publishedAt);
  }
  const ledgerById = new Map();
  const conflictingIds = new Set();
  for (const row of ledger) {
    const id = row.tiktokPostId;
    if (!videoId(id)) continue;
    // Ambiguous editorial attribution is withheld rather than inferred.
    if (ledgerById.has(id)) conflictingIds.add(id);
    ledgerById.set(id, row);
  }
  const search = new Map();
  for (const row of visibleStudio) {
    if (publicCounterWindow(row.publishedAt, row.snapshotAt) !== 48
      || !Object.hasOwn(row.trafficBasisPoints ?? {}, 'search')) continue;
    if (!search.has(row.videoId) || row.snapshotAt < search.get(row.videoId).snapshotAt) search.set(row.videoId, row);
  }
  const groups = new Map();
  const samples = visibleCounters.filter((row) => row.windowHours === 48 && known.has(row.videoId));
  const ages = samples.map((row) => (Date.parse(row.snapshotAt) - Date.parse(row.publishedAt)) / HOUR);
  for (const row of samples) {
    const publication = conflictingIds.has(row.videoId) ? null : ledgerById.get(row.videoId);
    const trace = publication?.explainer ?? publication?.trace ?? publication;
    const dimensions = {
      channel: 'tiktok', hook: trace?.hookFamily || null, theme: trace?.theme || null,
      voice: trace?.voiceId || null, profile: publication?.profile || trace?.profile || null,
    };
    const key = JSON.stringify(dimensions);
    if (!groups.has(key)) groups.set(key, { ...dimensions, videos: 0, views: [], shares: [], searchBasisPoints: [] });
    const group = groups.get(key);
    group.videos += 1;
    if (Object.hasOwn(row.metrics, 'views')) group.views.push(row.metrics.views);
    if (Object.hasOwn(row.metrics, 'shares')) group.shares.push(row.metrics.shares);
    const searchValue = search.get(row.videoId)?.trafficBasisPoints.search;
    if (searchValue !== undefined) group.searchBasisPoints.push(searchValue);
  }
  const summarize = (values) => ({
    n: values.length,
    mean: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
  });
  return {
    denominatorScope: 'known-video-ids',
    eligible: known.size,
    observedAgeHours: ages.length ? { min: Math.min(...ages), max: Math.max(...ages) } : null,
    measuredViews: samples.filter((row) => Object.hasOwn(row.metrics, 'views')).length,
    censoredViews: samples.filter((row) => row.censored.includes('views')).length,
    groups: [...groups.values()].map((group) => ({
      ...group, views: summarize(group.views), shares: summarize(group.shares), searchBasisPoints: summarize(group.searchBasisPoints),
    })),
  };
}
