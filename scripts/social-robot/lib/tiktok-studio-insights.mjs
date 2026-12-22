import {
  TIKTOK_CONTENT,
  TIKTOK_POST_LIST_API,
  TIKTOK_POST_STATUS_PUBLISHED,
  TIKTOK_POST_VISIBILITY_PUBLIC,
  ensureTikTokAccount,
  stepTracker,
  tiktokGuard,
} from './flows.mjs';
import {
  TIKTOK_STUDIO_RECENT_LIMIT,
  TIKTOK_STUDIO_TERM_LIMIT,
  tiktokStudioAgeWindow,
  tiktokStudioSearchTerm,
} from '../../lib/tiktok-studio-contract.mjs';

const ORIGIN = 'https://www.tiktok.com';
const PAGE_TIMEOUT_MS = 15_000;
const labels = {
  views: /^(Visualizzazioni video|Video views)$/iu,
  averageWatchTimeMs: /^(Tempo medio di visualizzazione|Average watch time)$/iu,
  totalWatchTimeMs: /^(Tempo di riproduzione totale|Total play time)$/iu,
  completionBasisPoints: /^(Guarda il video completo|Watched full video)$/iu,
  newFollowers: /^(Nuovi follower|New followers)$/iu,
};
const trafficLabels = {
  forYou: /^(Per te|For You)$/iu,
  search: /^(Cerca|Ricerca|Search)$/iu,
  personalProfile: /^(Profilo personale|Personal profile)$/iu,
  following: /^(Seguiti|Following)$/iu,
  sound: /^(Suono|Sound)$/iu,
  directMessages: /^(Messaggi diretti|Direct messages)$/iu,
  other: /^(Altro|Other)$/iu,
};

function count(text) {
  if (!/^\d+(?:[ .,\u00a0\u202f]\d{3})*$/u.test(text)) return null;
  const value = Number(text.replace(/\D/gu, ''));
  return Number.isSafeInteger(value) ? value : null;
}

function basisPoints(text) {
  if (!/^\d+(?:[.,]\d{1,2})?\s*%$/u.test(text)) return null;
  const value = Math.round(Number(text.replace(',', '.').replace(/\s*%$/u, '')) * 100);
  return value <= 10_000 ? value : null;
}

function milliseconds(text) {
  const compact = text.replace(/\s+/gu, '');
  const duration = /^(?:(\d+)h:)?(?:(\d+)m:)?(\d+(?:[.,]\d+)?)s$/iu.exec(compact);
  if (!duration) return null;
  const total = Math.round(1_000 * (
    Number(duration[1] || 0) * 3600 + Number(duration[2] || 0) * 60 + Number(duration[3].replace(',', '.'))
  ));
  return Number.isSafeInteger(total) ? total : null;
}

const metricParsers = { views: count, averageWatchTimeMs: milliseconds, totalWatchTimeMs: milliseconds, completionBasisPoints: basisPoints, newFollowers: count };

function labelValue(lines, label) {
  const index = lines.findIndex((line) => label.test(line));
  return index < 0 ? '' : lines[index + 1] ?? '';
}

function parseSearchQueries(lines) {
  const index = lines.findIndex((line) => /^(Query di ricerca|Termini di ricerca|Search queries)$/iu.test(line));
  if (index < 0) return null;
  if (/^(I dati sui video sono in fase di elaborazione|Video data is being processed)/iu.test(lines[index + 1] ?? '')) return null;
  const result = new Map();
  for (let at = index + 1; at + 1 < lines.length && result.size < TIKTOK_STUDIO_TERM_LIMIT; at += 2) {
    const share = basisPoints(lines[at + 1]);
    if (share === null) break;
    const query = tiktokStudioSearchTerm(lines[at]);
    if (query && !result.has(query)) result.set(query, { query, basisPoints: share });
  }
  return result.size ? [...result.values()] : null;
}

/** Read only the displayed aggregates. An inequality is not converted to zero. */
export function parseTikTokStudioVideoAnalytics(text) {
  const lines = String(text).split('\n').map((line) => line.trim()).filter(Boolean);
  const metrics = Object.fromEntries(Object.entries(labels).map(([key, label]) => (
    [key, metricParsers[key](labelValue(lines, label))]
  )));
  const start = lines.findIndex((line) => /^(Fonti di traffico|Traffic sources)$/iu.test(line));
  const trafficLines = start < 0 ? [] : lines.slice(start + 1, start + 20);
  const exact = {};
  const upper = {};
  for (const [source, label] of Object.entries(trafficLabels)) {
    const value = labelValue(trafficLines, label);
    if (value.startsWith('<')) {
      const bound = basisPoints(value.slice(1).trim());
      if (bound > 0) upper[source] = bound;
    } else {
      const share = basisPoints(value);
      if (share !== null) exact[source] = share;
    }
  }
  return {
    metrics,
    trafficBasisPoints: Object.keys(exact).length ? exact : null,
    ...(Object.keys(upper).length ? { trafficUpperBoundsBasisPoints: upper } : {}),
    searchQueries: parseSearchQueries(lines),
  };
}

export function selectTikTokStudioVideos(items, snapshotAt) {
  const byId = new Map();
  for (const item of items) {
    if (item?.status !== TIKTOK_POST_STATUS_PUBLISHED || item.visibility !== TIKTOK_POST_VISIBILITY_PUBLIC
      || typeof item.item_id !== 'string' || !/^\d{15,24}$/u.test(item.item_id)) continue;
    const stamp = String(item.create_time ?? '');
    const publishedMs = /^\d{10}$/u.test(stamp) ? Number(stamp) * 1_000 : Date.parse(stamp);
    if (!Number.isFinite(publishedMs) || publishedMs > Date.parse(snapshotAt)) continue;
    const publishedAt = new Date(publishedMs).toISOString();
    byId.set(item.item_id, { videoId: item.item_id, publishedAt });
  }
  return [...byId.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, TIKTOK_STUDIO_RECENT_LIMIT);
}

export async function collectTikTokStudioSnapshots({ page, ledger, now = () => new Date() }) {
  const step = stepTracker();
  const guard = tiktokGuard(page, step);
  step.set('studio-list');
  const items = new Map();
  let resolved;
  const enough = new Promise((resolve) => { resolved = resolve; });
  const onResponse = async (response) => {
    const url = new URL(response.url());
    if (url.origin !== ORIGIN || !TIKTOK_POST_LIST_API.test(url.pathname) || !response.ok()) return;
    const batch = (await response.json().catch(() => null))?.item_list;
    if (!Array.isArray(batch)) return;
    for (const row of batch) if (typeof row?.item_id === 'string') items.set(row.item_id, row);
    if (selectTikTokStudioVideos([...items.values()], now().toISOString()).length >= TIKTOK_STUDIO_RECENT_LIMIT) {
      resolved();
    }
  };
  let timer;
  page.on('response', onResponse);
  try {
    await page.goto(TIKTOK_CONTENT, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
    await ensureTikTokAccount({ page, guard, timeout: PAGE_TIMEOUT_MS });
    await Promise.race([enough, new Promise((resolve) => { timer = setTimeout(resolve, PAGE_TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
    page.off('response', onResponse);
  }
  if (!items.size) return { status: 'page-error', candidates: 0, snapshots: [] };
  const videos = selectTikTokStudioVideos([...items.values()], now().toISOString());
  const entries = Array.isArray(ledger) ? ledger : ledger?.posted ?? [];
  const ledgerIds = new Set(entries.map((row) => row?.tiktokPostId));
  const exactLedgerMatches = videos.filter(({ videoId }) => ledgerIds.has(videoId)).length;
  const snapshots = [];
  step.set('studio-video-analytics');
  for (const video of videos) {
    const url = new URL(`/tiktokstudio/analytics/${video.videoId}`, ORIGIN);
    try {
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
      await guard();
      const observed = new URL(page.url());
      if (observed.origin !== url.origin || observed.pathname !== url.pathname) continue;
      await page.getByText(labels.views, { exact: true }).first().waitFor({ timeout: PAGE_TIMEOUT_MS });
      const snapshotAt = now().toISOString();
      const metrics = parseTikTokStudioVideoAnalytics(await page.locator('body').innerText());
      if (Object.values(metrics.metrics).every((value) => value === null)) continue;
      snapshots.push({ ...video, snapshotAt, windowHours: tiktokStudioAgeWindow(video.publishedAt, snapshotAt), ...metrics });
    } catch (error) {
      await guard();
      if (error.name !== 'TimeoutError') throw error;
    }
  }
  const status = snapshots.length === videos.length && videos.length === TIKTOK_STUDIO_RECENT_LIMIT
    ? 'available' : snapshots.length || videos.length ? 'partial' : 'nothing-collected';
  return { status, candidates: videos.length, exactLedgerMatches, snapshots };
}
