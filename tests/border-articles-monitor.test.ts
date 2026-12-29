import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { borderArticleWindows, runBorderArticlesMonitor } from '../scripts/monitor-border-articles.mjs';

const now = new Date('2028-03-20T05:43:00Z');
const HOUR = 60 * 60 * 1000;
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * HOUR).toISOString();
/** `last` articles in the last 24 hours, `previous` in the 24 before, plus old undated ones. */
const registry = (last: number, previous: number) => [
  ...Array.from({ length: last }, (_, i) => ({ id: `a${i}`, date: hoursAgo(1 + i) })),
  ...Array.from({ length: previous }, (_, i) => ({ id: `b${i}`, date: hoursAgo(25 + i) })),
  { id: 'c1', date: hoursAgo(49) }, { id: 'c2', date: '2028-03-19' }, { id: 'c3', date: '' }, { id: 'c4' },
];

async function dryRun({
  articles = registry(3, 4) as unknown, hash, config = { fields: { paused: { booleanValue: false } }, updateTime: hoursAgo(200) } as unknown,
  configStatus = 200, token = 'synthetic-token' as string | null,
}: { articles?: unknown; hash?: string[]; config?: unknown; configStatus?: number; token?: string | null } = {}) {
  const body = JSON.stringify(articles);
  const hashes = [...(hash ?? [])];
  const fetchImpl = vi.fn(async (url: string, _options?: RequestInit) => {
    if (String(url).endsWith('/manifest.json')) {
      return new Response(JSON.stringify({ fileHashes: { 'articles.json': hashes.shift() ?? createHash('sha256').update(body).digest('hex') } }));
    }
    if (String(url).endsWith('/articles.json')) return new Response(body);
    return new Response(JSON.stringify(config), { status: configStatus });
  });
  const log = { log: vi.fn() };
  const wait = vi.fn(async () => {});
  const status = await runBorderArticlesMonitor({ now, getToken: async () => token, fetchImpl, wait, log });
  const firestoreCalls = fetchImpl.mock.calls.filter(([url]) => String(url).includes('firestore.googleapis.com'));
  return { status, firestoreCalls, log, wait };
}

describe('border articles monitor', () => {
  it('counts two half-open 24-hour windows and ignores entries without a time', () => {
    expect(borderArticleWindows(registry(5, 7), now)).toEqual([5, 7]);
    expect(borderArticleWindows([{ date: hoursAgo(0) }, { date: hoursAgo(24) }, { date: hoursAgo(48) }, { date: hoursAgo(-1) }], now)).toEqual([1, 1]);
  });

  it.each([
    ['a stopped section', 0, 0],
    ['two days just below the minimum', 7, 7],
  ])('raises an alarm for %s', async (_case, last, previous) => {
    const { status, firestoreCalls, log } = await dryRun({ articles: registry(last, previous) });
    expect(status).toBe('alarm');
    expect(firestoreCalls).toHaveLength(1);
    expect(log.log).toHaveBeenCalledWith(`[border-articles] status=alarm; last 24 h=${last}, previous 24 h=${previous}, minimum=8`);
  });

  it.each([[15, 15], [7, 8], [8, 7]])('stays quiet with %i and %i articles, without reading the configuration', async (last, previous) => {
    const { status, firestoreCalls } = await dryRun({ articles: registry(last, previous) });
    expect(status).toBe('ok');
    expect(firestoreCalls).toHaveLength(0);
  });

  it.each([
    ['paused', { fields: { paused: { booleanValue: true } }, updateTime: hoursAgo(200) }, 'paused'],
    ['without an explicit value', { fields: {}, updateTime: hoursAgo(200) }, 'paused'],
    ['resumed inside the measured windows', { fields: { paused: { booleanValue: false } }, updateTime: hoursAgo(47) }, 'pending'],
    ['resumed before the measured windows', { fields: { paused: { booleanValue: false } }, updateTime: hoursAgo(49) }, 'alarm'],
  ])('reads a low count against a generation %s', async (_case, config, expected) => {
    expect((await dryRun({ config })).status).toBe(expected);
  });

  it('reads the release again when the registry and its manifest do not match yet', async () => {
    const recovered = await dryRun({ hash: ['other release'] });
    expect(recovered.status).toBe('alarm');
    expect(recovered.wait).toHaveBeenCalledOnce();
    expect((await dryRun({ hash: ['x', 'x', 'x'] })).status).toBe('unavailable');
  });

  it.each([
    ['an empty registry', { articles: [] }],
    ['a registry of another shape', { articles: { articles: [] } }],
    ['no credentials', { token: null }],
    ['a refused configuration read', { configStatus: 403 }],
    ['a configuration without its update time', { config: { fields: { paused: { booleanValue: false } } } }],
  ])('never raises an alarm on %s', async (_case, options) => {
    expect((await dryRun(options)).status).toBe('unavailable');
  });

  it('runs every day and opens an issue only on the alarm', () => {
    const workflow = readFileSync('.github/workflows/border-articles-monitor.yml', 'utf8');
    expect(workflow).toContain("- cron: '43 5 * * *'");
    expect(workflow).toContain("if: steps.articles.outputs.status == 'alarm'");
    expect(workflow).toContain('node scripts/monitor-border-articles.mjs');
  });
});
