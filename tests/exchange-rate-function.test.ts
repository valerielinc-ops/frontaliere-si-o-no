import { afterEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => ({
  apps: [] as unknown[],
  set: vi.fn(async () => undefined),
  get: vi.fn(async () => ({ exists: false, data: () => undefined })),
  initializeApp: vi.fn(),
}));

vi.mock('firebase-admin/app', () => ({
  applicationDefault: () => ({}),
  getApps: () => admin.apps,
  getApp: () => admin.apps[0],
  initializeApp: (...args: unknown[]) => {
    admin.initializeApp(...args);
    admin.apps.push({});
    return admin.apps[0];
  },
}));
vi.mock('firebase-admin/firestore', () => ({
  FieldValue: { serverTimestamp: () => 'SERVER_TIMESTAMP' },
  getFirestore: () => ({
    collection: (name: string) => ({ doc: (id: string) => ({ path: `${name}/${id}`, get: admin.get, set: admin.set }) }),
  }),
}));
vi.mock('firebase-admin/remote-config', () => ({
  getRemoteConfig: () => ({
    getTemplate: async () => {
      // The real SDK throws the same way without a default app.
      if (!admin.apps.length) throw new Error('The default Firebase app does not exist.');
      return { parameters: { TWELVEDATA_API_KEY: { defaultValue: { value: 'test-key' } } } };
    },
  }),
}));

import {
  RATE_FAILURE_COOLDOWN_MS,
  RATE_FRESH_MS,
  RATE_READ_TIMEOUT_MS,
  RATE_WRITE_TIMEOUT_MS,
  createExchangeRateHandler,
  handleGetExchangeRate,
} from '../functions/src/exchangeRate.js';

const NOW = Date.UTC(2030, 0, 1, 12);

type Stored = { rate?: unknown; source?: unknown; ageMs?: number } | null;

function setup({ stored = null as Stored, provider = { rate: '1.0831' } as unknown } = {}) {
  let clock = NOW;
  const get = vi.fn(async () => ({
    exists: stored !== null,
    data: () => (stored === null ? undefined : {
      rate: stored.rate,
      source: stored.source ?? 'twelvedata',
      timestamp: { toMillis: () => NOW - (stored.ageMs ?? 0) },
    }),
  }));
  const set = vi.fn(async (_data: Record<string, unknown>, _options: unknown) => undefined);
  const fetchImpl = vi.fn(async (_url: string) => ({ json: async () => provider }));
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  // Partial doubles: the handler only touches the members stubbed here.
  const handle = createExchangeRateHandler({
    getRateRef: () => ({ get, set }) as never,
    getApiKey: async () => 'test-key',
    fetchImpl: fetchImpl as never,
    now: () => clock,
    logger: logger as never,
  });
  return { handle, get, set, fetchImpl, logger, advance: (ms: number) => { clock += ms; } };
}

const served = (rate: number) => ({ status: 200, body: { ok: true, rate } });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('getExchangeRate handler', () => {
  it('serves a stored rate younger than the freshness window without asking the provider', async () => {
    const t = setup({ stored: { rate: 1.07, ageMs: RATE_FRESH_MS - 1000 } });
    await expect(t.handle()).resolves.toEqual(served(1.07));
    expect(t.fetchImpl).not.toHaveBeenCalled();
    expect(t.set).not.toHaveBeenCalled();
  });

  it('refreshes an old rate and stores it with merge, leaving the history fields alone', async () => {
    const t = setup({ stored: { rate: 1.07, ageMs: RATE_FRESH_MS + 1000 } });
    await expect(t.handle()).resolves.toEqual(served(1.0831));
    expect(t.fetchImpl).toHaveBeenCalledTimes(1);
    expect(t.set).toHaveBeenCalledTimes(1);
    expect(t.set).toHaveBeenCalledWith(
      {
        rate: 1.0831,
        timestamp: 'SERVER_TIMESTAMP',
        updatedAt: new Date(NOW).toISOString(),
        source: 'twelvedata',
        writtenBy: 'server',
      },
      { merge: true },
    );
  });

  it.each([
    ['another source', { rate: 1.07, source: 'manual' }],
    ['a value outside the plausible band', { rate: 94, source: 'twelvedata' }],
    ['a timestamp in the future', { rate: 1.07, ageMs: -60 * 60 * 1000 }],
  ])('does not reuse a stored document with %s', async (_label, stored) => {
    const t = setup({ stored });
    await expect(t.handle()).resolves.toEqual(served(1.0831));
    expect(t.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('asks the provider once for callers that arrive together, then serves from memory', async () => {
    const t = setup({ stored: { rate: 1.07, ageMs: RATE_FRESH_MS * 3 } });
    const results = await Promise.all(Array.from({ length: 50 }, () => t.handle()));
    expect(results).toEqual(Array.from({ length: 50 }, () => served(1.0831)));
    t.advance(RATE_FRESH_MS - 1000);
    await expect(t.handle()).resolves.toEqual(served(1.0831));
    expect(t.fetchImpl).toHaveBeenCalledTimes(1);
    expect(t.get).toHaveBeenCalledTimes(1);
    expect(t.set).toHaveBeenCalledTimes(1);

    t.advance(2000);
    await t.handle();
    expect(t.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['zero', { rate: '0.00001' }, 'implausible_rate'],
    ['inverted pair out of band', { rate: '93.5' }, 'implausible_rate'],
    ['not a number', { rate: 'n/a' }, 'implausible_rate'],
    ['provider error', { message: 'run out of API credits' }, 'run out of API credits'],
  ])('rejects %s, stores nothing and waits before retrying', async (_label, provider, error) => {
    const t = setup({ provider });
    const failed = { status: 200, body: { ok: false, rate: null, error } };
    await expect(t.handle()).resolves.toEqual(failed);
    await expect(t.handle()).resolves.toEqual(failed);
    expect(t.fetchImpl).toHaveBeenCalledTimes(1);
    expect(t.set).not.toHaveBeenCalled();

    t.advance(RATE_FAILURE_COOLDOWN_MS);
    await t.handle();
    expect(t.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('still answers when Firestore cannot be read or written', async () => {
    const t = setup();
    t.get.mockRejectedValue(new Error('unavailable'));
    t.set.mockRejectedValue(new Error('PERMISSION_DENIED'));
    await expect(t.handle()).resolves.toEqual(served(1.0831));
    expect(t.logger.warn).toHaveBeenCalledTimes(1);
    expect(t.logger.error).toHaveBeenCalledTimes(1);
  });

  it('still answers when Firestore hangs', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.get.mockImplementation(() => new Promise(() => {}));
    t.set.mockImplementation(() => new Promise(() => {}));
    const pending = t.handle();
    await vi.advanceTimersByTimeAsync(RATE_READ_TIMEOUT_MS + RATE_WRITE_TIMEOUT_MS);
    await expect(pending).resolves.toEqual(served(1.0831));
  });

  it('initialises the admin app itself, then reads the key and writes the rate', async () => {
    const fetchImpl = vi.fn(async (_url: string) => ({ json: async () => ({ rate: '1.0831' }) }));
    vi.stubGlobal('fetch', fetchImpl);
    expect(admin.apps).toHaveLength(0);
    await expect(handleGetExchangeRate()).resolves.toEqual(served(1.0831));
    expect(admin.initializeApp).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toContain('apikey=test-key');
    expect(admin.set).toHaveBeenCalledTimes(1);
  });
});
