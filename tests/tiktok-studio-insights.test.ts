import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { isTikTokStudioBrowserInsightsApproved } from '../scripts/lib/social-automation-policy.mjs';
import { mergePrivateTikTokStudioSnapshots, updatePrivateSocialNativeInsights } from '../scripts/lib/social-native-insights-store.mjs';
import { validateSocialNativeInsightsDocument } from '../scripts/lib/social-native-insights-schema.mjs';
import { parseTikTokStudioVideoAnalytics, selectTikTokStudioVideos } from '../scripts/social-robot/lib/tiktok-studio-insights.mjs';
import { persistTikTokStudioInsights } from '../scripts/social-robot/persist-browser-insights.mjs';

const publishedAt = '2026-12-20T08:00:00.000Z';
const snapshotAt = '2026-12-21T08:00:00.000Z';
const asOf = new Date('2026-12-21T09:00:00.000Z');
const videoId = '1234567890123456789';
const displayed = ['Visualizzazioni video', '1.234', 'Tempo medio di visualizzazione', '2,68s',
  'Guarda il video completo', '0.8%', 'Nuovi follower', '0', 'Fonti di traffico', 'Per te',
  '99,6%', 'Cerca', '<0.1%', 'Termini di ricerca', 'lavorare in Ticino', '3.0%', 'x@example.org', '2.0%'];
const row = { videoId, publishedAt, snapshotAt, windowHours: 24, ...parseTikTokStudioVideoAnalytics(displayed.join('\n')) };

it('requires exact Studio approval independently of Display API', () => {
  expect(isTikTokStudioBrowserInsightsApproved({ TIKTOK_DISPLAY_ANALYTICS_APPROVED: 'true' })).toBe(false);
  expect(isTikTokStudioBrowserInsightsApproved({ TIKTOK_STUDIO_BROWSER_INSIGHTS_APPROVED: 'true' })).toBe(true);
});

it('keeps exact zeroes, unit conversions and strict bounds while dropping personal query patterns', () => {
  expect(row.metrics).toEqual({ views: 1234, averageWatchTimeMs: 2680, totalWatchTimeMs: null, completionBasisPoints: 80, newFollowers: 0 });
  expect(row.trafficBasisPoints).toEqual({ forYou: 9960 });
  expect(row.trafficUpperBoundsBasisPoints).toEqual({ search: 10 });
  expect(row.searchQueries).toEqual([{ query: 'lavorare in Ticino', basisPoints: 300 }]);
  expect(parseTikTokStudioVideoAnalytics('Termini di ricerca\nI dati sui video sono in fase di elaborazione.').searchQueries).toBeNull();
});

it('sorts and deduplicates the 10 newest public native IDs', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    item_id: String(1000000000000000000n + BigInt(i)), status: 102, visibility: 1,
    create_time: String(Date.parse(publishedAt) / 1000 + i),
  }));
  const draft = { ...rows[0], item_id: '3333333333333333333', status: 0 };
  expect(selectTikTokStudioVideos([rows[0], ...rows, draft], snapshotAt).map((item) => item.videoId))
    .toEqual(rows.slice(2).reverse().map((item) => item.item_id));
});

it('validates private snapshots and merges by age bucket, leaving old documents readable', () => {
  const document = { schemaVersion: 1, posts: [], sources: {} };
  const newer = { ...row, snapshotAt: '2026-12-21T08:30:00.000Z', windowHours: 72 };
  expect(() => validateSocialNativeInsightsDocument(document, { asOf })).not.toThrow();
  expect(() => validateSocialNativeInsightsDocument({ ...document, tiktokStudioSnapshots: [row, newer] }, { asOf })).not.toThrow();
  expect(() => validateSocialNativeInsightsDocument({ ...document, tiktokStudioSnapshots: [{ ...row, windowHours: 72 }] }, { asOf }))
    .toThrow('invalid TikTok Studio snapshot');
  expect(mergePrivateTikTokStudioSnapshots([row], [newer], { asOf })).toEqual([row, newer]);
  expect(mergePrivateTikTokStudioSnapshots([{ ...row, snapshotAt: '2026-12-21T07:00:00.000Z' }], [row], { asOf })).toEqual([row]);
});

it('writes through the private transaction and survives a legacy full-document writer', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'tiktok-studio-test-'));
  const snapshot = join(temporary, 'snapshot.json');
  let stored: Record<string, unknown> = { schemaVersion: 1, posts: [], sources: {} };
  const reference = { get: () => ({ exists: true, data: () => stored }) };
  const db = {
    collection: () => ({ doc: () => reference }),
    async runTransaction(operation: (tx: unknown) => Promise<unknown>) {
      return operation({ get: reference.get, set: (_ref: unknown, value: typeof stored) => { stored = value; } });
    },
  };
  try {
    writeFileSync(snapshot, JSON.stringify({ snapshots: [row] }));
    expect(await persistTikTokStudioInsights({ snapshot, dryRun: true, db, now: asOf })).toMatchObject({ status: 'ready' });
    expect(stored).not.toHaveProperty('tiktokStudioSnapshots');
    expect(await persistTikTokStudioInsights({ snapshot, db, now: asOf })).toMatchObject({ status: 'persisted', imported: 1 });
    expect(stored).toMatchObject({ tiktokStudioSnapshots: [row], sources: { tiktokStudioInsights: { status: 'available' } } });
    await updatePrivateSocialNativeInsights(db, () => ({ schemaVersion: 1, posts: [], sources: {} }), { updatedAt: asOf });
    expect(stored.tiktokStudioSnapshots).toEqual([row]);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
