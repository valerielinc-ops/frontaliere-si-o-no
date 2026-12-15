import { describe, expect, it } from 'vitest';
import {
  HEARTBEAT_HOURS,
  classifyFile,
  classifyPath,
  equalIgnoringTimestamps,
  heartbeatDue,
  summaryStateChanged,
} from '../scripts/ci/crawler-wave-diff.mjs';

const NOW = Date.parse('2026-12-15T21:00:00Z');
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();
const slice = (generatedAt: string, jobs: unknown[] = [{ id: 'a', title: 'T', crawledAt: generatedAt }]) => JSON.stringify({ generatedAt, jobs });
const SLICE_PATH = 'data/jobs/by-crawler/coop.json';

describe('filtro "solo timestamp" dell\'ondata', () => {
  it('riconosce solo slice e summary dei crawler', () => {
    expect(classifyPath(SLICE_PATH)).toEqual({ kind: 'slice', key: 'coop' });
    expect(classifyPath('data/jobs-crawler-summaries/coop.json')).toEqual({ kind: 'summary', key: 'coop' });
    expect(classifyPath('data/jobs-crawler-summaries/by-crawler/coop.json')).toEqual({ kind: 'summary', key: 'coop' });
    expect(classifyPath('data/crawler-health.json')).toBeNull();
    expect(classifyPath('data/jobs/by-crawler/x/y.json')).toBeNull();
  });

  it('i timestamp volatili non contano, un campo vero si', () => {
    expect(equalIgnoringTimestamps({ a: 1, crawledAt: 'x' }, { a: 1, crawledAt: 'y' })).toBe(true);
    expect(equalIgnoringTimestamps({ a: 1, jobs: [{ title: 'A', checkedAt: 1 }] }, { a: 1, jobs: [{ title: 'B', checkedAt: 1 }] })).toBe(false);
    expect(equalIgnoringTimestamps({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
  });

  it('battito: 24 h / 72 h / 5 giorni sul generatedAt della base', () => {
    expect(HEARTBEAT_HOURS).toEqual({ 1: 24, 2: 72, 4: 120 });
    expect(heartbeatDue({ generatedAt: iso(23) }, 1, NOW)).toBe(false);
    expect(heartbeatDue({ generatedAt: iso(25) }, 1, NOW)).toBe(true);
    expect(heartbeatDue({ generatedAt: iso(71) }, 2, NOW)).toBe(false);
    expect(heartbeatDue({ generatedAt: iso(119) }, 4, NOW)).toBe(false);
    expect(heartbeatDue({ generatedAt: iso(121) }, 4, NOW)).toBe(true);
    expect(heartbeatDue({}, 4, NOW)).toBe(true);
  });

  it('ripristina la base solo se identica a meno dei timestamp e il battito non e\' dovuto', () => {
    const base = slice(iso(10));
    const next = slice(iso(0));
    expect(classifyFile({ filePath: SLICE_PATH, baseText: base, nextText: next, tier: 1, nowMs: NOW })).toMatchObject({ restore: true, reason: 'timestamp-only' });
    expect(classifyFile({ filePath: SLICE_PATH, baseText: slice(iso(30)), nextText: next, tier: 1, nowMs: NOW })).toMatchObject({ restore: false, reason: 'heartbeat' });
    expect(classifyFile({ filePath: SLICE_PATH, baseText: base, nextText: slice(iso(0), [{ id: 'b' }]), tier: 1, nowMs: NOW })).toMatchObject({ restore: false, reason: 'substantive' });
    expect(classifyFile({ filePath: SLICE_PATH, baseText: null, nextText: next, tier: 1, nowMs: NOW })).toMatchObject({ restore: false, reason: 'new-file' });
    expect(classifyFile({ filePath: SLICE_PATH, baseText: '{', nextText: next, tier: 1, nowMs: NOW })).toMatchObject({ restore: false, reason: 'unreadable-json' });
    expect(classifyFile({ filePath: 'data/other.json', baseText: base, nextText: next, tier: 1, nowMs: NOW })).toMatchObject({ restore: false });
  });

  it('un summary con cooldown/esito/abort cambiati e\' sostanziale anche se il resto e\' uguale', () => {
    const base = JSON.stringify({ generatedAt: iso(10), crawlers: { coop: { lastFetchOutcome: 'ok' } } });
    const next = JSON.stringify({ generatedAt: iso(0), crawlers: { coop: { lastFetchOutcome: 'rate-limited' } } });
    expect(summaryStateChanged(JSON.parse(base), JSON.parse(next))).toBe(true);
    expect(classifyFile({ filePath: 'data/jobs-crawler-summaries/coop.json', baseText: base, nextText: next, tier: 1, nowMs: NOW }).restore).toBe(false);
    const same = JSON.stringify({ generatedAt: iso(0), crawlers: { coop: { lastFetchOutcome: 'ok' } } });
    expect(classifyFile({ filePath: 'data/jobs-crawler-summaries/coop.json', baseText: base, nextText: same, tier: 1, nowMs: NOW })).toMatchObject({ restore: true });
  });
});
