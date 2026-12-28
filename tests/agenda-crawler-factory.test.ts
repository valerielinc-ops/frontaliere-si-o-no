/**
 * Reusable agenda crawler factory (#3644, F2 of #3125): the fetch → parse →
 * merge-by-id → DOM-drift-guard → write-slice orchestration shared by every
 * per-source agenda crawler (currently scripts/crawl-ge-agenda.mjs, the pilot
 * non-TI canton). No live network — `fetchImpl` is always injected.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgendaCrawler } from '../scripts/lib/agenda-crawler-factory.mjs';
import { failIfSourceUnreachable } from '../scripts/lib/icms-agenda.mjs';
import { EVENT_SOURCES } from '../scripts/lib/events-utils.mjs';

const TEST_SOURCE_KEY = 'test-agenda-factory';
// La slice va in tmpdir (`sliceDir`), non in data/events/by-source/: un file
// creato nel checkout durante la run lo vedono anche gli altri test che
// scandiscono quella directory, e resta lì se il test muore a metà.
const SLICE_DIR = mkdtempSync(path.join(os.tmpdir(), 'agenda-factory-'));
const slicePath = path.join(SLICE_DIR, `${TEST_SOURCE_KEY}.json`);
afterAll(() => rmSync(SLICE_DIR, { recursive: true, force: true }));

// Register a throwaway EVENT_SOURCES entry for the duration of this file —
// EVENT_SOURCES is a plain (non-frozen) object shared across the module
// graph, same pattern other events tests rely on for fixture data.
EVENT_SOURCES[TEST_SOURCE_KEY] = {
  key: TEST_SOURCE_KEY,
  label: 'Test Agenda Factory Fixture',
  homepage: 'https://example.test/agenda',
  canton: 'ZZ',
};

afterEach(() => {
  rmSync(slicePath, { force: true });
});

function makeConfig(overrides = {}) {
  return {
    sourceKey: TEST_SOURCE_KEY,
    baseUrl: (i: number) => `https://example.test/agenda?page=${i}`,
    parseDayHtml: () => [],
    mirrorImages: false,
    politeDelayMs: 0,
    imageMirrorDelayMs: 0,
    fetchTimeoutMs: 50,
    sliceDir: SLICE_DIR,
    ...overrides,
  };
}

function okResponse(body: string) {
  return { ok: true, text: async () => body };
}

describe('createAgendaCrawler — config validation', () => {
  it('throws without sourceKey/baseUrl/parseDayHtml', () => {
    expect(() => createAgendaCrawler({ baseUrl: () => '', parseDayHtml: () => [] } as never)).toThrow(/sourceKey/);
    expect(() => createAgendaCrawler({ sourceKey: 'x', parseDayHtml: () => [] } as never)).toThrow(/baseUrl/);
    expect(() => createAgendaCrawler({ sourceKey: 'x', baseUrl: () => '' } as never)).toThrow(/parseDayHtml/);
  });

  it('throws when sourceKey has no matching EVENT_SOURCES entry', () => {
    expect(() => createAgendaCrawler(makeConfig({ sourceKey: 'no-such-source' }))).toThrow(/EVENT_SOURCES/);
  });
});

describe('createAgendaCrawler — crawl()', () => {
  it('enriches each deduplicated event before writing the source slice', async () => {
    const event = { id: 'src:priced', title: 'Workshop', startDate: '2026-08-01', url: 'https://example.test/event' };
    const fetchImpl = async (url: string) => okResponse(url === event.url ? 'CHF 50' : '<html></html>');
    const price = { amount: 50, currency: 'CHF', isFree: false };
    const enrichEvent = vi.fn(async (entry, fetchHtml) => ({ ...entry, ...(await fetchHtml(entry.url) ? { price } : {}) }));
    const crawler = createAgendaCrawler(makeConfig({ fetchImpl, parseDayHtml: () => [event], iterations: 2, enrichEvent }));
    const result = await crawler.crawl();
    expect(enrichEvent).toHaveBeenCalledTimes(1);
    expect(result.events[0].price).toEqual(price);
    expect(JSON.parse(readFileSync(slicePath, 'utf8')).events[0].price).toEqual(price);
  });

  it('preserves listing metadata if detail enrichment throws', async () => {
    const event = { id: 'src:failed', title: 'Workshop', startDate: '2026-08-01' };
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl: async () => okResponse('<html></html>'), parseDayHtml: () => [event], iterations: 1,
      enrichEvent: async () => { throw new Error('detail unavailable'); },
    }));
    const result = await crawler.crawl({ dryRun: true });
    expect(result.events[0]).toMatchObject(event);
    expect(result.written).toBe(false);
  });

  it('counts a null detail result as a failure while keeping the listing row', async () => {
    const event = { id: 'src:null-detail', title: 'Workshop', startDate: '2026-08-01' };
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl: async () => okResponse('<html></html>'), parseDayHtml: () => [event], iterations: 1,
      enrichEvent: async () => null,
    }));
    const result = await crawler.crawl({ dryRun: true });
    expect(result.events[0]).toMatchObject(event);
    expect(result.detailFailureIds).toEqual([event.id]);
    expect(result.detailAttemptCount).toBe(1);
    expect(result.written).toBe(false);
  });

  it('passes an explicit source-backed detail strategy through to slice merge', async () => {
    const startDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const events = Array.from({ length: 20 }, (_, index) => ({
      id: `ge-agenda:factory-${index}`,
      title: `Listing ${index}`,
      startDate,
    }));
    const failedIds = new Set(events.slice(0, 4).map((event) => event.id));
    const crawler = createAgendaCrawler(makeConfig({
      sourceKey: 'ge-agenda',
      fetchImpl: async () => okResponse('<html></html>'),
      parseDayHtml: () => events,
      iterations: 1,
      detailFailureStrategy: 'source-backed-listing',
      enrichEvent: async (event) => (failedIds.has(event.id) ? null : event),
    }));

    const result = await crawler.crawl();

    expect(result.written).toBe(true);
    expect(result.detailFailureIds).toEqual([...failedIds]);
    const written = JSON.parse(readFileSync(path.join(SLICE_DIR, 'ge-agenda.json'), 'utf8'));
    expect(written.events.find((event: any) => event.id === events[0].id).title).toBe('Listing 0');
  });

  it('merges events by id across iterations, extending endDate forward, and writes the slice', async () => {
    const fetchImpl = async () => okResponse('<html></html>');
    const parseDayHtml = (_html: string, i: number) => [
      { id: 'src:evt-1', title: 'Recurring Event', startDate: `2026-08-0${i + 1}` },
      ...(i === 0 ? [{ id: 'src:evt-2', title: 'One-off Event', startDate: '2026-08-01' }] : []),
    ];
    const crawler = createAgendaCrawler(makeConfig({ fetchImpl, parseDayHtml, iterations: 3 }));
    const result = await crawler.crawl({ iterations: 3 });

    expect(result.written).toBe(true);
    expect(result.pagesOk).toBe(3);
    expect(result.pagesFail).toBe(0);

    const byId = Object.fromEntries(result.events.map((e: any) => [e.id, e]));
    expect(byId['src:evt-1'].startDate).toBe('2026-08-01');
    expect(byId['src:evt-1'].endDate).toBe('2026-08-03'); // extended across iterations 0,1,2
    expect(byId['src:evt-2'].endDate).toBeUndefined(); // seen once — no extension

    // Per-event sourceKey/sourceName — attribution and source-specific
    // rendering consume these fields from each normalized event. The crawler
    // does not promote its catalog label to an event organizer.
    for (const e of result.events) {
      expect(e.sourceKey).toBe(TEST_SOURCE_KEY);
      expect(e.sourceName).toBe('Test Agenda Factory Fixture');
      expect(e.organizer).toBeUndefined();
      expect(e.performer).toBeUndefined();
    }

    expect(existsSync(slicePath)).toBe(true);
    const written = JSON.parse(readFileSync(slicePath, 'utf-8'));
    expect(written).toMatchObject({ schemaVersion: 1, sourceKey: TEST_SOURCE_KEY, canton: 'ZZ' });
    // cron-count-ok: la slice e' quella di fixture che il crawler sotto test ha appena scritto (sourceKey di test), non un file del cron.
    expect(written.events).toHaveLength(2);
  });

  it('dry-run never writes the slice, even with events parsed', async () => {
    const fetchImpl = async () => okResponse('<html></html>');
    const parseDayHtml = () => [{ id: 'src:evt-1', title: 'Event', startDate: '2026-08-01' }];
    const crawler = createAgendaCrawler(makeConfig({ fetchImpl, parseDayHtml, iterations: 1 }));
    const result = await crawler.crawl({ iterations: 1, dryRun: true });

    expect(result.written).toBe(false);
    expect(result.events).toHaveLength(1);
    expect(existsSync(slicePath)).toBe(false);
  });

  it('DOM-drift guard: pages load OK but 0 events parsed → exitCode 1, no slice write', async () => {
    const fetchImpl = async () => okResponse('<html>no cards here</html>');
    const crawler = createAgendaCrawler(makeConfig({ fetchImpl, parseDayHtml: () => [], iterations: 2 }));

    const previousExitCode = process.exitCode;
    process.exitCode = 0;
    const result = await crawler.crawl({ iterations: 2 });

    expect(result.written).toBe(false);
    expect(result.pagesOk).toBe(2);
    expect(process.exitCode).toBe(1);
    expect(existsSync(slicePath)).toBe(false);

    process.exitCode = previousExitCode;
  });

  it('all pages failing is treated as transient: no exitCode flip, no slice write', async () => {
    const fetchImpl = async () => ({ ok: false, text: async () => '' });
    const crawler = createAgendaCrawler(makeConfig({ fetchImpl, parseDayHtml: () => [], iterations: 2 }));

    const previousExitCode = process.exitCode;
    process.exitCode = 0;
    const result = await crawler.crawl({ iterations: 2 });

    expect(result.written).toBe(false);
    expect(result.pagesOk).toBe(0);
    expect(result.pagesFail).toBe(2);
    expect(process.exitCode).toBe(0);
    expect(existsSync(slicePath)).toBe(false);

    process.exitCode = previousExitCode;
  });

  it('stops after three exhausted pages, exposes the outage and preserves the slice', async () => {
    const savedSlice = JSON.stringify({ events: [{ id: 'src:last-good' }] });
    writeFileSync(slicePath, savedSlice);
    const fetchImpl = vi.fn(async (_url: string) => { throw new TypeError('fetch failed'); });
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl, iterations: 40, maxConsecutiveFailures: 3, fetchRetryBaseMs: 0,
    }));

    const result = await crawler.crawl();

    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(
      [0, 0, 1, 1, 2, 2].map((page) => `https://example.test/agenda?page=${page}`),
    );
    expect(result).toMatchObject({ pagesOk: 0, pagesFail: 3, written: false });
    const setExitCode = vi.fn();
    expect(failIfSourceUnreachable(TEST_SOURCE_KEY, result, setExitCode)).toBe(true);
    expect(setExitCode).toHaveBeenCalledWith(1);
    expect(readFileSync(slicePath, 'utf8')).toBe(savedSlice);
  });

  it('resets the failed-page streak when a page succeeds', async () => {
    const event = { id: 'src:recovered', title: 'Recovered event', startDate: '2026-08-01' };
    const fetchImpl = vi.fn(async (url: string) => (
      [2, 5].includes(Number(new URL(url).searchParams.get('page')))
        ? okResponse('<html></html>')
        : new Response(null, { status: 404 })
    ));
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl, iterations: 6, maxConsecutiveFailures: 3, parseDayHtml: () => [event],
    }));

    const result = await crawler.crawl({ dryRun: true });

    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(result).toMatchObject({ pagesOk: 2, pagesFail: 4, events: [expect.objectContaining(event)] });
  });

  it('preserves the slice if pagination stops after a successful page', async () => {
    const savedSlice = JSON.stringify({ events: [{ id: 'src:last-good' }] });
    writeFileSync(slicePath, savedSlice);
    const fetchImpl = vi.fn(async (url: string) => (
      url.endsWith('=0') ? okResponse('<html></html>') : new Response(null, { status: 404 })
    ));
    const enrichEvent = vi.fn();
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl, iterations: 40, maxConsecutiveFailures: 3, enrichEvent,
      parseDayHtml: () => [{ id: 'src:partial', title: 'Partial result', startDate: '2026-08-01' }],
    }));

    await expect(crawler.crawl()).rejects.toThrow('3 consecutive page fetch failures');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(enrichEvent).not.toHaveBeenCalled();
    expect(readFileSync(slicePath, 'utf8')).toBe(savedSlice);
  });

  it.each([403, 429])('stops on listing HTTP %s before a retry or the next page', async (status) => {
    const fetchImpl = vi.fn(async () => new Response(null, { status }));
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl, iterations: 40, stopOnAccessBlocked: true, fetchRetryBaseMs: 0,
    }));

    await expect(crawler.crawl()).rejects.toThrow(`HTTP ${status}`);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(existsSync(slicePath)).toBe(false);
  });

  it('stops on a blocked detail and preserves the previous slice', async () => {
    const savedSlice = JSON.stringify({ events: [{ id: 'src:last-good' }] });
    writeFileSync(slicePath, savedSlice);
    const fetchImpl = vi.fn(async (url: string) => (
      url.includes('?page=') ? okResponse('<html></html>') : new Response(null, { status: 429 })
    ));
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl, iterations: 1, stopOnAccessBlocked: true, fetchRetryBaseMs: 0,
      parseDayHtml: () => [
        { id: 'src:a', url: 'https://example.test/a' },
        { id: 'src:b', url: 'https://example.test/b' },
      ],
      enrichEvent: async (event, fetchHtml) => { await fetchHtml(event.url); return event; },
    }));

    await expect(crawler.crawl()).rejects.toThrow('HTTP 429');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(readFileSync(slicePath, 'utf8')).toBe(savedSlice);
  });

  it('stops on a page the parser itself fetches when access is blocked', async () => {
    const fetchImpl = vi.fn(async (url: string) => (
      url.includes('?page=') ? okResponse('<html></html>') : new Response(null, { status: 403 })
    ));
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl, iterations: 1, stopOnAccessBlocked: true, fetchRetryBaseMs: 0,
      parseDayHtml: async () => { await crawler.fetchHtml('https://example.test/a'); return []; },
    }));

    await expect(crawler.crawl()).rejects.toThrow('HTTP 403');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries a transient network failure once and recovers the page', async () => {
    const event = { id: 'src:retry', title: 'Recovered event', startDate: '2026-08-01' };
    let attempts = 0;
    const fetchImpl = async () => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return okResponse('<html></html>');
    };
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl,
      parseDayHtml: () => [event],
      iterations: 1,
      fetchRetryBaseMs: 0,
    }));

    const result = await crawler.crawl({ dryRun: true });

    expect(attempts).toBe(2);
    expect(result.pagesOk).toBe(1);
    expect(result.pagesFail).toBe(0);
    expect(result.events).toEqual([expect.objectContaining(event)]);
  });

  it('retries a transient HTTP response but remains fail-closed after exhaustion', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 503,
      text: async () => '',
    }));
    const crawler = createAgendaCrawler(makeConfig({
      fetchImpl,
      iterations: 1,
      fetchRetryBaseMs: 0,
    }));

    const result = await crawler.crawl({ dryRun: true });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.pagesOk).toBe(0);
    expect(result.pagesFail).toBe(1);
    expect(result.written).toBe(false);
  });

  it('does not retry a persistent HTTP client error', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 404,
      text: async () => '',
    }));
    const crawler = createAgendaCrawler(makeConfig({ fetchImpl, iterations: 1, fetchRetryBaseMs: 0 }));

    const result = await crawler.crawl({ dryRun: true });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.pagesOk).toBe(0);
    expect(result.pagesFail).toBe(1);
  });

  it('a fetchImpl that throws (e.g. abort) counts as a failed page, not a crash', async () => {
    const fetchImpl = async () => {
      throw new Error('aborted');
    };
    const crawler = createAgendaCrawler(makeConfig({ fetchImpl, parseDayHtml: () => [], iterations: 1 }));
    const result = await crawler.crawl({ iterations: 1 });
    expect(result.pagesFail).toBe(1);
    expect(result.written).toBe(false);
  });

  it('horizonDays stops paging once the furthest-seen startDate reaches the horizon', async () => {
    const calledPages: number[] = [];
    const fetchImpl = async (url: string) => {
      calledPages.push(Number(new URL(url).searchParams.get('page')));
      return okResponse('<html></html>');
    };
    const now = Date.now();
    const farFuture = new Date(now + 100 * 86400000).toISOString().slice(0, 10);
    const parseDayHtml = (_html: string, i: number) => [
      { id: `src:evt-${i}`, title: `Event ${i}`, startDate: i === 0 ? farFuture : '2020-01-01' },
    ];
    const crawler = createAgendaCrawler(
      makeConfig({ fetchImpl, parseDayHtml, iterations: 50, horizonDays: 21 }),
    );
    const result = await crawler.crawl({ iterations: 50 });

    // Horizon already exceeded on iteration 0 — loop must break right after it.
    expect(calledPages).toEqual([0]);
    expect(result.pagesOk).toBe(1);
  });

  it('stopOnEmptyPage stops after 2 consecutive empty-but-ok pages, only once >=1 event was collected', async () => {
    const calledPages: number[] = [];
    const fetchImpl = async (url: string) => {
      calledPages.push(Number(new URL(url).searchParams.get('page')));
      return okResponse('<html></html>');
    };
    // Page 0 empty (must NOT stop yet — nothing collected so far), page 1 has
    // one event, pages 2+3 empty (2 consecutive after >=1 event) → stop
    // before ever reaching page 4.
    const parseDayHtml = (_html: string, i: number) =>
      i === 1 ? [{ id: 'src:evt-1', title: 'Event', startDate: '2026-08-01' }] : [];
    const crawler = createAgendaCrawler(
      makeConfig({ fetchImpl, parseDayHtml, iterations: 10, stopOnEmptyPage: true }),
    );
    const result = await crawler.crawl({ iterations: 10 });

    expect(calledPages).toEqual([0, 1, 2, 3]);
    expect(result.events).toHaveLength(1);
  });

  it('a parseDayHtml that throws on one iteration does not abort the whole crawl', async () => {
    const fetchImpl = async () => okResponse('<html></html>');
    const parseDayHtml = (_html: string, i: number) => {
      if (i === 0) throw new Error('selector exploded');
      return [{ id: 'src:evt-1', title: 'Event', startDate: '2026-08-01' }];
    };
    const crawler = createAgendaCrawler(makeConfig({ fetchImpl, parseDayHtml, iterations: 2 }));
    const result = await crawler.crawl({ iterations: 2 });
    expect(result.written).toBe(true);
    expect(result.events).toHaveLength(1);
  });
});
