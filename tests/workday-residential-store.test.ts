import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WorkdayRateLimitCooldownError,
  createWorkdayRequestContext,
  resetWorkdayImplicitRateLimitStateForTests,
} from '../scripts/lib/ats-clients/workday-client.mjs';
import {
  checkWorkdayCooldown,
  hydrateWorkdayCooldown,
  resetWorkdayCooldownRegistryForTests,
  workdayCooldownSummaryField,
} from '../scripts/lib/workday-rate-limit-cooldown.mjs';
import { buildPageStoreEntry, writePageStoreFiles } from '../scripts/lib/residential-page-store.mjs';
import {
  createWorkdayStoreGate,
  residentialMemberFromEnv,
  setWorkdayStoreGate,
} from '../scripts/lib/workday-residential-store.mjs';

const HOUR = 60 * 60 * 1000;
const API_BASE = 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External';
const T0 = Date.parse('2026-12-16T21:00:00.000Z');
const FETCHED_AT = '2026-12-16T07:00:00Z';
const SLICE_DIR = ['data', 'jobs', 'by-crawler'].join('/');
const LIST_BODY = JSON.stringify({ appliedFacets: { locationCountry: ['ch'] }, limit: 20, offset: 0, searchText: '' });
const LIST_BODY_REORDERED = JSON.stringify({ searchText: '', offset: 0, limit: 20, appliedFacets: { locationCountry: ['ch'] } });
const LIST_RESPONSE = { total: 1, jobPostings: [{ externalPath: '/job/Zurich/Role_R1' }] };
const DETAIL_RESPONSE = { jobPostingInfo: { title: 'Role' } };

let dir: string;
let fetchCalls: string[];
let logs: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workday-residential-store-test-'));
  fetchCalls = [];
  logs = [];
  vi.stubEnv('JOBS_CRAWLER_RETRIES', '0');
  vi.stubEnv('JOBS_CRAWLER_RETRY_BASE_MS', '0');
  resetWorkdayCooldownRegistryForTests();
  resetWorkdayImplicitRateLimitStateForTests();
  vi.stubGlobal('fetch', async (url: string) => {
    fetchCalls.push(String(url));
    return new Response(JSON.stringify({ network: true }), { status: 200 });
  });
});

afterEach(() => {
  setWorkdayStoreGate(null);
  resetWorkdayCooldownRegistryForTests();
  resetWorkdayImplicitRateLimitStateForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeStore({ complete = true, withDetail = true } = {}) {
  const entries = [buildPageStoreEntry({ method: 'POST', url: `${API_BASE}/jobs`, body: LIST_BODY, status: 200, text: JSON.stringify(LIST_RESPONSE) })];
  if (withDetail) entries.push(buildPageStoreEntry({ method: 'GET', url: `${API_BASE}/job/Zurich/Role_R1`, status: 200, text: JSON.stringify(DETAIL_RESPONSE) }));
  writePageStoreFiles({ stageDir: dir, member: 'acme', family: 'workday', fetchedAt: FETCHED_AT, complete, requests: entries.length, entries });
}

function installGate(env: Record<string, string> = {}, members: Array<{ member: string; family?: string }> = [{ member: 'acme', family: 'workday' }]) {
  const gate = createWorkdayStoreGate({
    env: { JOBS_HOUSEKEEPING_SCOPE: 'acme', JOBS_RESIDENTIAL_SNAPSHOT_DIR: dir, ...env },
    loadMembers: () => members,
    now: () => T0,
    log: (line: string) => { logs.push(line); },
    registerExit: false,
  });
  setWorkdayStoreGate(gate);
  return gate;
}

/** The previous run's summary said: 9 rate-limited runs, next attempt in 3 days. */
function inheritCooldown() {
  hydrateWorkdayCooldown({
    tenant: API_BASE,
    firstRateLimitedAt: new Date(T0 - 20 * 24 * HOUR).toISOString(),
    lastRateLimitedAt: new Date(T0 - 2 * HOUR).toISOString(),
    consecutiveRuns: 9,
    nextAttemptAfter: new Date(T0 + 3 * 24 * HOUR).toISOString(),
    outcome: 'rate-limited',
  }, T0);
}

function context() {
  return createWorkdayRequestContext(API_BASE, {
    relayFallback: null,
    browserFallback: null,
    fallbackCooldownMs: 0,
    egressStateDir: null,
    cooldownNow: () => T0,
    cooldownSleep: async () => {},
  } as never);
}

async function attempt(url: string, options: Record<string, unknown>) {
  const ctx = context();
  try {
    return { data: await ctx.request(url, { retries: 0, retryBaseMs: 0, ...options }), error: null as unknown };
  } catch (error) {
    return { data: null, error };
  } finally {
    await ctx.close();
  }
}

describe('member of the process', () => {
  it('comes from the explicit variable, the housekeeping scope or the slice name, in that order', () => {
    expect(residentialMemberFromEnv({ JOBS_RESIDENTIAL_MEMBER: 'lonza', JOBS_HOUSEKEEPING_SCOPE: 'roche' })).toBe('lonza');
    expect(residentialMemberFromEnv({ JOBS_HOUSEKEEPING_SCOPE: 'roche', JOBS_SLICE_FILE: `${SLICE_DIR}/novartis.json` })).toBe('roche');
    expect(residentialMemberFromEnv({ JOBS_SLICE_FILE: `${SLICE_DIR}/swisscom-sede-ticino.json` })).toBe('swisscom-sede-ticino');
    expect(residentialMemberFromEnv({ JOBS_SLICE_FILE: '/tmp/other.json' })).toBe('');
    expect(residentialMemberFromEnv({ JOBS_RESIDENTIAL_MEMBER: '../etc' })).toBe('');
    expect(residentialMemberFromEnv({})).toBe('');
  });

  it('stays off for a member that is not a registered workday member, without the member, or when switched off', () => {
    expect(installGate({}, []).enabled()).toBe(false);
    expect(installGate({}, [{ member: 'acme', family: 'other' }]).enabled()).toBe(false);
    expect(installGate({}, [{ member: 'other', family: 'workday' }]).enabled()).toBe(false);
    expect(installGate({ JOBS_HOUSEKEEPING_SCOPE: '' }).enabled()).toBe(false);
    expect(installGate({ JOBS_RESIDENTIAL_PAGE_STORE: '0' }).enabled()).toBe(false);
    expect(installGate().enabled()).toBe(true);
  });
});

describe('Workday client with a residential page-store', () => {
  it('serves every request of a complete store with ZERO network requests and clears the inherited cooldown', async () => {
    writeStore();
    const gate = installGate();
    inheritCooldown();
    expect(checkWorkdayCooldown(API_BASE, T0)).toBeTruthy();

    const list = await attempt(`${API_BASE}/jobs`, { method: 'POST', body: LIST_BODY });
    const detail = await attempt(`${API_BASE}/job/Zurich/Role_R1`, { method: 'GET' });

    expect(list.error).toBeNull();
    expect(list.data).toEqual(LIST_RESPONSE);
    expect(detail.data).toEqual(DETAIL_RESPONSE);
    expect(fetchCalls).toHaveLength(0);
    expect(gate.counters).toEqual({ hits: 2, misses: 0, errors: 0 });
    expect(checkWorkdayCooldown(API_BASE, T0)).toBeNull();
    expect(workdayCooldownSummaryField(T0)).toBeNull();
    expect(logs.some((line) => /complete/.test(line) && /acme/.test(line))).toBe(true);
  });

  it('matches a POST whose JSON fields are in another order', async () => {
    writeStore();
    installGate();
    const list = await attempt(`${API_BASE}/jobs`, { method: 'POST', body: LIST_BODY_REORDERED });
    expect(list.data).toEqual(LIST_RESPONSE);
    expect(fetchCalls).toHaveLength(0);
  });

  it('sends ONE network request for a request the complete store lacks, and logs the miss', async () => {
    writeStore({ withDetail: false });
    const gate = installGate();
    inheritCooldown();

    const list = await attempt(`${API_BASE}/jobs`, { method: 'POST', body: LIST_BODY });
    const detail = await attempt(`${API_BASE}/job/Zurich/Role_R1`, { method: 'GET' });

    expect(list.data).toEqual(LIST_RESPONSE);
    expect(detail.data).toEqual({ network: true });
    expect(fetchCalls).toEqual([`${API_BASE}/job/Zurich/Role_R1`]);
    expect(gate.counters).toEqual({ hits: 1, misses: 1, errors: 0 });
    expect(logs.some((line) => line.includes('miss GET') && line.includes('Role_R1'))).toBe(true);
    // The tenant answered this run: nothing to remember.
    expect(workdayCooldownSummaryField(T0)).toBeNull();
  });

  it('a 429 on the one missing request starts a NEW series (1), not the 10th consecutive run', async () => {
    writeStore({ withDetail: false });
    installGate();
    inheritCooldown();
    vi.stubGlobal('fetch', async (url: string) => { fetchCalls.push(String(url)); return new Response('', { status: 429 }); });

    await attempt(`${API_BASE}/jobs`, { method: 'POST', body: LIST_BODY });
    const detail = await attempt(`${API_BASE}/job/Zurich/Role_R1`, { method: 'GET' });

    expect(detail.error).toBeTruthy();
    expect(fetchCalls).toHaveLength(1);
    const field = workdayCooldownSummaryField(T0);
    expect(field?.consecutiveRuns).toBe(1);
    expect(field?.outcome).toBe('rate-limited');
  });

  it('with a PARTIAL store serves the hits, keeps the cooldown and sends nothing for the misses', async () => {
    writeStore({ complete: false, withDetail: false });
    const gate = installGate();
    inheritCooldown();

    const list = await attempt(`${API_BASE}/jobs`, { method: 'POST', body: LIST_BODY });
    const detail = await attempt(`${API_BASE}/job/Zurich/Role_R1`, { method: 'GET' });

    expect(list.data).toEqual(LIST_RESPONSE);
    expect(detail.error).toBeInstanceOf(WorkdayRateLimitCooldownError);
    expect(fetchCalls).toHaveLength(0);
    expect(gate.counters.hits).toBe(1);
    expect(gate.counters.misses).toBe(1);
    expect(checkWorkdayCooldown(API_BASE, T0)).toBeTruthy();
    const field = workdayCooldownSummaryField(T0);
    expect(field?.consecutiveRuns).toBe(9);
    expect(field?.outcome).toBe('rate-limited-cooldown');
  });

  it('with a partial store and an expired cooldown the misses still go to the network, one request each', async () => {
    writeStore({ complete: false, withDetail: false });
    installGate();
    // No inherited cooldown.
    const detail = await attempt(`${API_BASE}/job/Zurich/Role_R1`, { method: 'GET' });
    expect(detail.data).toEqual({ network: true });
    expect(fetchCalls).toHaveLength(1);
  });

  it.each([
    ['store_missing', () => undefined],
    ['store_stale', () => writeStore()],
  ])('falls back to the cooldown and the network path on %s, with the outcome in the log', async (outcome, prepare) => {
    prepare();
    const gate = installGate(outcome === 'store_stale' ? { JOBS_RESIDENTIAL_PAGE_STORE_MAX_AGE_H: '1' } : {});
    inheritCooldown();

    const list = await attempt(`${API_BASE}/jobs`, { method: 'POST', body: LIST_BODY });

    expect(list.error).toBeInstanceOf(WorkdayRateLimitCooldownError);
    expect(fetchCalls).toHaveLength(0);
    expect(gate.counters.errors).toBe(1);
    expect(logs.some((line) => line.includes(outcome))).toBe(true);
    expect(checkWorkdayCooldown(API_BASE, T0)).toBeTruthy();
  });

  it('does nothing when the gate is off: a request without a store follows the old path', async () => {
    writeStore();
    installGate({}, []);
    const detail = await attempt(`${API_BASE}/job/Zurich/Role_R1`, { method: 'GET' });
    expect(detail.data).toEqual({ network: true });
    expect(fetchCalls).toHaveLength(1);
  });

  it('is skipped for a response that is not a 2xx or not JSON: that request is a miss', async () => {
    const entries = [buildPageStoreEntry({ method: 'GET', url: `${API_BASE}/job/Zurich/Role_R1`, status: 200, text: 'not json' })];
    writePageStoreFiles({ stageDir: dir, member: 'acme', family: 'workday', fetchedAt: FETCHED_AT, complete: true, entries });
    const gate = installGate();
    const detail = await attempt(`${API_BASE}/job/Zurich/Role_R1`, { method: 'GET' });
    expect(detail.data).toEqual({ network: true });
    expect(gate.counters.misses).toBe(1);
  });
});
