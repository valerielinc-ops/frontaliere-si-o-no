import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  TRAFFIC_SCHEDULER_WORKFLOW,
  dispatchTrafficScheduler,
  isTrafficCollectionSlot,
} from '../functions/src/trafficSchedulerDispatch.js';
import { latestTrafficCollectionSlotAtOrBefore } from '../functions/src/lib/trafficCollectionCalendar.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const nominalSlot = latestTrafficCollectionSlotAtOrBefore(Date.now())!;
const nominalTime = nominalSlot.getTime();

describe('traffic scheduler Cloud dispatch', () => {
  it('uses eight weekday slots that fit the provider quota budget', () => {
    expect(isTrafficCollectionSlot('2026-09-22T04:00:00Z')).toBe(false);
    expect(isTrafficCollectionSlot('2026-09-22T05:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-22T07:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-22T07:30:00Z')).toBe(false);
    expect(isTrafficCollectionSlot('2026-09-22T11:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-22T11:30:00Z')).toBe(false);
    expect(isTrafficCollectionSlot('2026-09-22T14:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-22T17:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-22T17:30:00Z')).toBe(false);
    expect(isTrafficCollectionSlot('2026-09-22T18:00:00Z')).toBe(false);

    const weekdaySlots = [];
    for (let hour = 0; hour < 24; hour += 1) {
      for (const minute of [0, 30]) {
        const iso = `2026-09-22T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`;
        if (isTrafficCollectionSlot(iso)) weekdaySlots.push(`${hour}:${minute}`);
      }
    }
    expect(weekdaySlots).toEqual(['5:0', '6:0', '7:0', '11:0', '14:0', '15:0', '16:0', '17:0']);
  });

  it('preserves the four weekend slots without weekday half-hours', () => {
    expect(isTrafficCollectionSlot('2026-09-20T06:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-20T10:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-20T14:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-20T18:00:00Z')).toBe(true);
    expect(isTrafficCollectionSlot('2026-09-20T14:30:00Z')).toBe(false);
  });

  it('finds the latest calendar slot at or before an instant (freshness check, #9658)', () => {
    const at = (iso: string) => latestTrafficCollectionSlotAtOrBefore(iso)?.toISOString();
    expect(at('2026-09-22T11:00:00Z')).toBe('2026-09-22T11:00:00.000Z');
    expect(at('2026-09-22T13:10:50Z')).toBe('2026-09-22T11:00:00.000Z');
    expect(at('2026-09-22T10:59:59Z')).toBe('2026-09-22T07:00:00.000Z');
    expect(at('2026-09-22T03:59:00Z')).toBe('2026-09-21T17:00:00.000Z');
    expect(at('2026-09-21T03:59:00Z')).toBe('2026-09-20T18:00:00.000Z');
    expect(at('2026-09-19T05:59:00Z')).toBe('2026-09-18T17:00:00.000Z');
  });

  it('dispatches the existing workflow on a due slot', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const result = await dispatchTrafficScheduler({
      scheduledAt: nominalSlot,
      now: () => nominalTime + 21 * 60_000,
      fetchImpl,
      getRepoConfigImpl: async () => ({ pat: 'test-token', owner: 'owner', repo: 'repo' }),
    });

    expect(result).toMatchObject({ dispatched: true, status: 204 });
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://api.github.com/repos/owner/repo/actions/workflows/${TRAFFIC_SCHEDULER_WORKFLOW}/dispatches`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ ref: 'main', inputs: { collection_slot_utc: nominalSlot.toISOString() } }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it.each([
    { input: 'Date', scheduledAt: nominalSlot },
    { input: 'epoch', scheduledAt: nominalTime },
    { input: 'ISO with seconds', scheduledAt: new Date(nominalTime + 12_345).toISOString() },
  ])('uses the same canonical nominal slot for collection and shadow for $input', async ({ scheduledAt }) => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
    const readShadowConfig = vi.fn(async () => ({ enabled: true, tileCap: 10 }));

    await dispatchTrafficScheduler({
      scheduledAt, now: () => nominalTime + 15_000,
      fetchImpl, readShadowConfig,
      getRepoConfigImpl: async () => ({ pat: 'test-token', owner: 'owner', repo: 'repo' }),
    });

    expect(readShadowConfig).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1].body))).toEqual({
      ref: 'main',
      inputs: {
        collection_slot_utc: nominalSlot.toISOString(),
        shadow_slot_utc: nominalSlot.toISOString(),
      },
    });
  });

  it.each([
    { reason: 'missing event time', scheduledAt: undefined, current: nominalTime },
    { reason: 'future slot', scheduledAt: nominalSlot, current: nominalTime - 1 },
    { reason: 'future event within the nominal minute', scheduledAt: nominalTime + 1_000, current: nominalTime },
  ])('dispatches without slot inputs for $reason', async ({ scheduledAt, current }) => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
    const readShadowConfig = vi.fn(async () => ({ enabled: true, tileCap: 10 }));

    await dispatchTrafficScheduler({
      scheduledAt, now: () => current,
      fetchImpl, readShadowConfig,
      getRepoConfigImpl: async () => ({ pat: 'test-token', owner: 'owner', repo: 'repo' }),
    });

    expect(readShadowConfig).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1].body))).toEqual({ ref: 'main' });
  });

  it.each([
    { reason: 'shadow disabled', current: nominalTime + 15_000, shadow: { enabled: false, tileCap: 10 }, reads: 1 },
    { reason: 'shadow quota zero', current: nominalTime + 15_000, shadow: { enabled: true, tileCap: 0 }, reads: 1 },
    { reason: 'shadow window expired', current: nominalTime + 21 * 60_000, shadow: { enabled: true, tileCap: 10 }, reads: 0 },
  ])('still supplies the ordinary slot when $reason', async ({ current, shadow, reads }) => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
    const readShadowConfig = vi.fn(async () => shadow);

    await dispatchTrafficScheduler({
      scheduledAt: nominalTime + 12_345,
      now: () => current,
      fetchImpl, readShadowConfig,
      getRepoConfigImpl: async () => ({ pat: 'test-token', owner: 'owner', repo: 'repo' }),
    });

    expect(readShadowConfig).toHaveBeenCalledTimes(reads);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1].body))).toEqual({
      ref: 'main', inputs: { collection_slot_utc: nominalSlot.toISOString() },
    });
  });

  it('does not read credentials or dispatch outside a collection slot', async () => {
    const fetchImpl = vi.fn();
    const getRepoConfigImpl = vi.fn();
    const result = await dispatchTrafficScheduler({
      scheduledAt: '2026-09-22T11:30:00Z',
      fetchImpl,
      getRepoConfigImpl,
    });

    expect(result).toMatchObject({ dispatched: false, reason: 'not_collection_slot' });
    expect(getRepoConfigImpl).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails loudly when the dispatch API rejects the slot', async () => {
    await expect(dispatchTrafficScheduler({
      scheduledAt: '2026-09-22T14:00:00Z',
      fetchImpl: async () => new Response('denied', { status: 403 }),
      getRepoConfigImpl: async () => ({ pat: 'test-token', owner: 'owner', repo: 'repo' }),
    })).rejects.toThrow('traffic_scheduler_dispatch_failed:403:denied');
  });

  it('keeps Cloud Scheduler as the only scheduled clock for the workflow', () => {
    const workflow = readFileSync(`${root}/.github/workflows/traffic-scheduler.yml`, 'utf8');
    const functionsIndex = readFileSync(`${root}/functions/index.js`, 'utf8');
    expect(workflow).not.toMatch(/^\s+schedule:/m);
    expect(functionsIndex).toContain('export const dispatchTrafficCollection = onSchedule(');
    expect(functionsIndex).toContain("schedule: '0 * * * *'");
  });

  it('leaves bounded tail time after the full traffic collection pass', () => {
    const workflow = readFileSync(`${root}/.github/workflows/traffic-scheduler.yml`, 'utf8');
    const timeout = Number(/jobs:\s+collect:[\s\S]*?timeout-minutes:\s*(\d+)/u.exec(workflow)?.[1]);
    expect(timeout).toBeGreaterThanOrEqual(30);
  });

  it('uses a complete blobless checkout for the non-thin history push', () => {
    const workflow = readFileSync(`${root}/.github/workflows/traffic-scheduler.yml`, 'utf8');
    const checkout = workflow.match(/- name: Checkout[\s\S]*?- name: Setup Node\.js/u)?.[0] ?? '';
    const retry = workflow.match(/- name: Retry Checkout[\s\S]*?- name: Setup Node\.js/u)?.[0] ?? '';

    expect(checkout).toContain('fetch-depth: 0');
    expect(checkout).toContain('filter: blob:none');
    expect(checkout).toContain('continue-on-error: true');
    expect(retry).toContain("if: steps.checkout.outcome == 'failure'");
    expect(retry).toContain('uses: actions/checkout@v7');
    expect(retry).toContain('fetch-depth: 0');
    expect(retry).toContain('filter: blob:none');
    expect(retry).not.toContain('continue-on-error');
  });
});
