import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHostRefusalHold } from '../scripts/lib/host-refusal-hold.mjs';
import {
  WorkdayAuthError,
  classifyWorkdayForbidden,
  fetchWorkdayJsonWithRetry,
  resetWorkdayBurstStateForTests,
  resetWorkdayImplicitRateLimitStateForTests,
} from '../scripts/lib/ats-clients/workday-client.mjs';

const API_BASE = 'https://tenant.wd3.myworkdayjobs.com/wday/cxs/tenant/External';
const URL_A = `${API_BASE}/jobs`;
const URL_B = `${API_BASE}/job/one`;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers },
);

const call = (url: string, retries = 3) => fetchWorkdayJsonWithRetry(API_BASE, url, {
  retries, retryBaseMs: 0, browserFallback: null, relayFallback: null, egressStateDir: null,
});

beforeEach(() => {
  resetWorkdayImplicitRateLimitStateForTests();
  resetWorkdayBurstStateForTests({ baseMs: 1, maxMs: 4 });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetWorkdayImplicitRateLimitStateForTests();
});

describe('classifyWorkdayForbidden', () => {
  it('reads a Retry-After, a spent rate-limit header or a throttle wording as throttling', () => {
    expect(classifyWorkdayForbidden({ status: 403, retryAfter: '3' })).toBe('burst');
    expect(classifyWorkdayForbidden({ status: 403, headers: new Headers({ 'x-ratelimit-remaining': '0' }) })).toBe('burst');
    expect(classifyWorkdayForbidden({ status: 403, headers: new Headers({ 'ratelimit-remaining': '0' }) })).toBe('burst');
    expect(classifyWorkdayForbidden({ status: 403, body: '{"error":"Too many requests, slow down"}' })).toBe('burst');
  });

  it('lets an explicit throttle wording prevail over the generic word blocked', () => {
    expect(classifyWorkdayForbidden({ status: 403, body: 'Request blocked: too many requests' })).toBe('burst');
    expect(classifyWorkdayForbidden({ status: 403, body: 'blocked, rate limit exceeded' })).toBe('burst');
    expect(classifyWorkdayForbidden({ status: 403, body: 'Request blocked: slow down' })).toBe('burst');
  });

  it('keeps an explicit denial or a challenge as the access answer even next to throttle words', () => {
    expect(classifyWorkdayForbidden({ status: 403, body: 'Access denied' })).toBe('denied');
    expect(classifyWorkdayForbidden({ status: 403, body: 'Forbidden' })).toBe('denied');
    expect(classifyWorkdayForbidden({ status: 403, body: 'Request blocked' })).toBe('denied');
    expect(classifyWorkdayForbidden({ status: 403, body: 'Access denied: too many requests' })).toBe('denied');
    expect(classifyWorkdayForbidden({ status: 403, body: 'Just a moment... too many requests' })).toBe('denied');
    expect(classifyWorkdayForbidden({ status: 403, body: 'too many requests', headers: new Headers({ 'cf-mitigated': 'challenge' }) })).toBe('denied');
    expect(classifyWorkdayForbidden({ status: 403, retryAfter: '3', body: 'Request blocked' })).toBe('denied');
  });

  it.each([
    ['a bare 403', { status: 403 }],
    ['a 403 with an unrelated empty JSON body', { status: 403, body: '{}' }],
    ['a rate-limit header with budget left', { status: 403, headers: new Headers({ 'x-ratelimit-remaining': '17' }) }],
    ['a 401', { status: 401, retryAfter: '3' }],
    ['a denial in the body', { status: 403, retryAfter: '3', body: '<h1>Access Denied</h1> Reference #18.2f' }],
    ['a challenge page', { status: 403, body: '<title>Just a moment...</title> too many requests' }],
    ['a Cloudflare mitigation header', { status: 403, retryAfter: '3', headers: new Headers({ 'cf-mitigated': 'challenge' }) }],
  ])('keeps %s as a denial', (_label, input) => {
    expect(classifyWorkdayForbidden(input as any)).toBe('denied');
  });
});

describe('Workday 403 from a burst', () => {
  it('retries a 403 that carries Retry-After and returns the data once it clears', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(403, '{}', { 'retry-after': '0' }))
      .mockResolvedValueOnce(json(200, { total: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(call(URL_A)).resolves.toEqual({ total: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a 403 whose body says it is a throttle', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(403, '{"error":"too many requests"}'))
      .mockResolvedValueOnce(json(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(call(URL_B)).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a bare 403, even right after a served response, as the access block it always was, with no retry', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(200, { total: 1 }))
      .mockResolvedValue(json(403, ''));
    vi.stubGlobal('fetch', fetchMock);
    await call(URL_A);
    await expect(call(URL_B)).rejects.toBeInstanceOf(WorkdayAuthError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a 403 with a denial body as an access block even with a Retry-After', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValue(json(403, '<h1>Access Denied</h1>', { 'retry-after': '2' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(call(URL_B)).rejects.toBeInstanceOf(WorkdayAuthError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ends a 403 that never clears as the same WorkdayAuthError after a bounded number of tries', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(403, '', { 'retry-after': '0' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(call(URL_A, 2)).rejects.toMatchObject({ name: 'WorkdayAuthError', statusCode: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('never treats a 401 as a burst', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(401, '', { 'retry-after': '0' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(call(URL_A)).rejects.toBeInstanceOf(WorkdayAuthError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('createHostRefusalHold', () => {
  const clock = () => {
    let t = 1_000;
    const slept: number[] = [];
    return {
      now: () => t,
      sleep: async (ms: number) => { slept.push(ms); t += ms; },
      advance: (ms: number) => { t += ms; },
      slept,
    };
  };

  it('escalates a refusal that arrives after the hold ended, up to the ceiling', () => {
    const c = clock();
    const hold = createHostRefusalHold({ baseMs: 1_000, maxMs: 4_000, now: c.now, sleep: c.sleep });
    const lengths = [];
    for (let i = 0; i < 5; i++) {
      lengths.push(hold.refused('h') - c.now());
      c.advance(hold.remainingMs('h') + 1);
    }
    expect(lengths).toEqual([1_000, 2_000, 4_000, 4_000, 4_000]);
  });

  it('counts the refusals of one burst once and lets only a longer hint lengthen the hold', () => {
    const c = clock();
    const hold = createHostRefusalHold({ baseMs: 1_000, maxMs: 60_000, now: c.now, sleep: c.sleep });
    const first = hold.refused('h');
    for (let i = 0; i < 8; i++) hold.refused('h');
    expect(hold.refused('h')).toBe(first);
    expect(hold.refused('h', 10_000)).toBe(c.now() + 10_000);
    c.advance(hold.remainingMs('h') + 1);
    expect(hold.refused('h') - c.now()).toBe(2_000);
  });

  it('honours a Retry-After longer than the escalation, resets on served, and keeps hosts apart', async () => {
    const c = clock();
    const hold = createHostRefusalHold({ baseMs: 1_000, maxMs: 60_000, now: c.now, sleep: c.sleep });
    expect(hold.refused('a', 7_000) - c.now()).toBe(7_000);
    expect(hold.remainingMs('b')).toBe(0);
    await hold.wait('a');
    expect(c.slept).toEqual([7_000]);
    expect(hold.remainingMs('a')).toBe(0);
    hold.refused('a');
    c.advance(hold.remainingMs('a') + 1);
    hold.served('a');
    expect(hold.refused('a') - c.now()).toBe(1_000);
  });

  it('waits again when another refusal pushed the hold out while it slept', async () => {
    const c = clock();
    const hold = createHostRefusalHold({ baseMs: 1_000, maxMs: 60_000, now: c.now, sleep: async (ms: number) => {
      c.slept.push(ms);
      c.advance(ms);
      if (c.slept.length === 1) hold.refused('a', 5_000);
    } });
    hold.refused('a');
    await hold.wait('a');
    expect(c.slept).toEqual([1_000, 5_000]);
  });
});
