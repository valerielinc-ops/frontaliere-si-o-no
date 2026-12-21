import { describe, expect, it, vi } from 'vitest';
import {
  collectPublicTikTokCounters,
  mergePublicTikTokCounters,
  parsePublicTikTokVideo,
  publicCounterWindow,
  publicTikTokWeeklyPanel,
} from '../scripts/lib/tiktok-public-counters.mjs';
import { runPublicTikTokCounters } from '../scripts/tiktok-public-counters.mjs';

const id = '7721374151407111446';
const other = '7721374151407111447';
const publishedAt = '2026-12-15T00:00:00.000Z';
const snapshotAt = '2026-12-17T02:00:00.000Z';
const now = () => new Date(snapshotAt);
const profile = 'https://www.tiktok.com/@frontaliereticino';
const sample = (changes = {}) => ({
  id,
  createTime: Date.parse(publishedAt) / 1000,
  author: { uniqueId: 'frontaliereticino' },
  stats: { playCount: '1.2K', diggCount: 0, shareCount: 3 },
  ...changes,
});
const html = (item = sample()) => (
  `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: item } } },
  })}</script>`
);

describe('TikTok public counters', () => {
  it('requires the same video and owner, distinguishes censored, absent and zero', () => {
    expect(parsePublicTikTokVideo(html(), id)).toEqual({
      videoId: id, publishedAt, metrics: { likes: 0, shares: 3 }, censored: ['views'],
    });
    expect(parsePublicTikTokVideo(html(sample({ id: other })), id)).toBeNull();
    expect(parsePublicTikTokVideo(html(sample({ author: { uniqueId: 'another' } })), id)).toBeNull();
    expect(parsePublicTikTokVideo(html(sample({ privateItem: true })), id)).toBeNull();
    expect(parsePublicTikTokVideo('<title>Verify</title>', id)).toBeNull();
  });

  it('limits observations to the window after the target', () => {
    expect(publicCounterWindow(publishedAt, '2026-12-16T23:59:59.000Z')).toBeNull();
    expect(publicCounterWindow(publishedAt, '2026-12-17T00:00:00.000Z')).toBe(48);
    expect(publicCounterWindow(publishedAt, '2026-12-18T00:00:00.000Z')).toBeNull();
    expect(publicCounterWindow(publishedAt, '2026-12-22T00:00:00.000Z')).toBe(168);
    expect(publicCounterWindow(publishedAt, '2026-12-23T00:00:00.000Z')).toBeNull();
  });

  it('deduplicates discovery and uses only fixed owned public URLs without redirects', async () => {
    const fetchImpl = vi.fn(async (url) => new Response(url === profile
      ? `<a href="/@frontaliereticino/video/${id}">one</a><a href="https://other.example/@frontaliereticino/video/${other}">bad</a>`
      : html()));
    const result = await collectPublicTikTokCounters([{ videoId: id, publishedAt }], { now, fetchImpl });
    expect(result).toMatchObject({ candidates: 1, profileIds: 1, failures: 0, additions: [{ videoId: id, windowHours: 48 }] });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([profile, `${profile}/video/${id}`]);
    expect(fetchImpl).toHaveBeenCalledWith(profile, expect.objectContaining({ redirect: 'manual' }));
  });

  it('keeps the first exact measurement, groups exact ledger matches only and uses the observable denominator', () => {
    const row = { videoId: id, publishedAt, snapshotAt, windowHours: 48, metrics: { views: 0, shares: 3 }, censored: [] };
    const partial = { ...row, snapshotAt: '2026-12-17T03:00:00.000Z', metrics: {}, censored: ['views'] };
    const at = new Date('2026-12-18');
    const counters = mergePublicTikTokCounters([row], [partial], at.getTime());
    expect(counters).toEqual([row]);
    const panel = publicTikTokWeeklyPanel({
      counters,
      studio: [
        { videoId: id, publishedAt, snapshotAt, trafficBasisPoints: { search: 45 } },
        { videoId: other, publishedAt, snapshotAt, trafficBasisPoints: { search: 1 } },
      ],
      ledger: [{ tiktokPostId: id, hookFamily: 'mito', voiceId: 'cedar', profile: 'standard' }],
      asOf: at,
    });
    expect(panel).toMatchObject({ denominatorScope: 'known-video-ids', eligible: 2, measuredViews: 1, groups: [{
      hook: 'mito', voice: 'cedar', profile: 'standard',
      views: { n: 1, mean: 0 }, shares: { n: 1, mean: 3 }, searchBasisPoints: { n: 1, mean: 45 },
    }] });
  });

  it('does not count rows observed after the requested historical report date', () => {
    const counters = [{ videoId: id, publishedAt, snapshotAt, windowHours: 48, metrics: { views: 100 }, censored: [] }];
    const studio = [{ videoId: id, publishedAt, snapshotAt }];
    const panel = publicTikTokWeeklyPanel({ counters, studio, asOf: new Date('2026-12-17T01:00:00.000Z') });
    expect(panel).toMatchObject({ eligible: 0, measuredViews: 0, observedAgeHours: null });
  });

  it('does not read even the public source if a scheduled run is disabled', async () => {
    const fetchImpl = vi.fn();
    expect(await runPublicTikTokCounters({ dryRun: false, env: {}, fetchImpl, now })).toEqual({ status: 'off' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
