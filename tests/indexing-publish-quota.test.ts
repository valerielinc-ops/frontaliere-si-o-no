// @vitest-environment node
/**
 * The retries of one URL_UPDATED/URL_DELETED notification are one notification:
 * the shared daily quota (200) is reserved once, not once per attempt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLedger, reserveQuota, spentOn } from '../scripts/lib/indexing-jobs-planner.mjs';
import { publish, DAILY_BUDGET } from '../scripts/submit-google-indexing-jobs.js';

const URL_ = 'https://frontaliereticino.ch/cerca-lavoro-ticino/cuoco-lugano-abc123/';
const day = '2026-12-24';
const answer = (status: number) => new Response(status === 200 ? '{}' : 'backend error', { status });

async function send(statuses: Array<number | Error>, ledger = createLedger(day)) {
  const fetchMock = vi.fn(async () => {
    const next = statuses.shift();
    if (next === undefined) throw new Error('unexpected extra request');
    if (next instanceof Error) throw next;
    return answer(next);
  });
  vi.stubGlobal('fetch', fetchMock);
  const pending = publish('token', URL_, 'URL_UPDATED', 1, () => reserveQuota(ledger, day));
  await vi.runAllTimersAsync();
  return { result: await pending, requests: fetchMock.mock.calls.length, spent: spentOn(ledger, day) };
}

describe('publish reserves the shared quota once per URL', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('three 503 in a row cost one request of the day', async () => {
    const r = await send([503, 503, 503]);
    expect(r.result).toMatchObject({ ok: false, status: 503 });
    expect(r.requests).toBe(3);
    expect(r.spent).toBe(1);
  });

  it('a 503 followed by a 200 costs one', async () => {
    const r = await send([503, 200]);
    expect(r.result).toMatchObject({ ok: true, status: 200 });
    expect(r.requests).toBe(2);
    expect(r.spent).toBe(1);
  });

  it('transport errors are retried under the same reservation', async () => {
    const r = await send([new Error('socket hang up'), new Error('socket hang up'), 200]);
    expect(r.result).toMatchObject({ ok: true });
    expect(r.spent).toBe(1);
  });

  it('a URL that gets the last free slot still has its retries', async () => {
    const ledger = createLedger(day);
    ledger.days[day] = DAILY_BUDGET - 1;
    const r = await send([503, 200], ledger);
    expect(r.result).toMatchObject({ ok: true });
    expect(r.spent).toBe(DAILY_BUDGET);
  });

  it('with the quota spent nothing is sent', async () => {
    const ledger = createLedger(day);
    ledger.days[day] = DAILY_BUDGET;
    const r = await send([], ledger);
    expect(r.result).toMatchObject({ ok: false, quotaExhausted: true });
    expect(r.requests).toBe(0);
  });
});
