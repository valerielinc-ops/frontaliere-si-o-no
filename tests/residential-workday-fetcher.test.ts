import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createWorkdayRequestContext,
  fetchWorkdayJobDetail,
  fetchWorkdayJobs,
  resetWorkdayImplicitRateLimitStateForTests,
} from '../scripts/lib/ats-clients/workday-client.mjs';
import { resetWorkdayCooldownRegistryForTests } from '../scripts/lib/workday-rate-limit-cooldown.mjs';
import { readResidentialPageStore } from '../scripts/lib/residential-page-store.mjs';
import { createRecordingFetch } from '../scripts/lib/residential-recording-fetch.mjs';
import {
  EXIT,
  addToBudget,
  isWorkdayHost,
  parseArgs,
  readBudget,
  recordMember,
  replayCrawl,
  shouldSkipRefresh,
  shouldUploadPartial,
} from '../scripts/residential/workday-store.mjs';

const BASE = 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External';
const ENTRY = { member: 'acme', fetcher: 'scripts/residential/workday-store.mjs', family: 'workday', sparse: [], crawl: { module: 'x', export: 'y' } };
const PATHS = ['/job/Zurich/Role_R1', '/job/Basel/Role_R2', '/job/Bern/Role_R3'];

let dir: string;
let requests: Array<{ method: string; url: string; body?: string }>;
let respond: (call: { method: string; url: string; body?: string }) => Response;

function workdayServer(call: { method: string; url: string; body?: string }) {
  if (call.method === 'POST') {
    const { offset, limit } = JSON.parse(call.body as string);
    const page = PATHS.slice(offset, offset + limit).map((externalPath) => ({ externalPath, title: externalPath }));
    return new Response(JSON.stringify({ total: PATHS.length, jobPostings: page }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response(JSON.stringify({ jobPostingInfo: { title: call.url.split('/').pop() } }), { status: 200, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workday-fetcher-test-'));
  requests = [];
  respond = workdayServer;
  vi.stubEnv('JOBS_CRAWLER_RETRIES', '0');
  vi.stubEnv('JOBS_CRAWLER_RETRY_BASE_MS', '0');
  vi.stubEnv('JOBS_RESIDENTIAL_PAGE_STORE', '0');
  vi.stubEnv('WORKDAY_BROWSER_FALLBACK', '0');
  resetWorkdayCooldownRegistryForTests();
  resetWorkdayImplicitRateLimitStateForTests();
  vi.stubGlobal('fetch', async (input: string, init: { method?: string; body?: string } = {}) => {
    const call = { method: init.method || 'GET', url: String(input), body: init.body };
    requests.push(call);
    return respond(call);
  });
});

afterEach(() => {
  resetWorkdayCooldownRegistryForTests();
  resetWorkdayImplicitRateLimitStateForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The crawl of a member: listing pages of 2, then one detail per posting, as the real parsers do. */
async function crawl(options: { extraDetail?: () => boolean } = {}) {
  const context = createWorkdayRequestContext(BASE, { relayFallback: null, egressStateDir: null } as never);
  const jobs: unknown[] = [];
  try {
    for await (const posting of fetchWorkdayJobs(BASE, { requestContext: context, pageSize: 2, minDelayMs: 0, locationFilters: ['ch'] } as never)) {
      const detail = await fetchWorkdayJobDetail(BASE, (posting as { externalPath: string }).externalPath, { requestContext: context } as never);
      if (detail) jobs.push(detail);
    }
    if (options.extraDetail?.()) await fetchWorkdayJobDetail(BASE, '/job/Extra/Role_R9', { requestContext: context } as never);
  } finally {
    await context.close();
  }
  return jobs;
}

const noWait = { minIntervalMs: 0, sleep: async () => {} };

describe('recording fetch', () => {
  it('records 2xx responses, paces requests and refuses hosts that are not allowed', async () => {
    let clock = 1_000_000;
    const sleeps: number[] = [];
    const real = async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    const recorder = createRecordingFetch({
      realFetch: real as never,
      cap: 10,
      minIntervalMs: 1100,
      allowedHost: isWorkdayHost,
      now: () => clock,
      sleep: async (ms: number) => { sleeps.push(ms); clock += ms; },
    });
    await recorder.fetch(`${BASE}/jobs`, { method: 'POST', body: '{"offset":0}' });
    clock += 300;
    await recorder.fetch(`${BASE}/job/a`);
    expect(sleeps).toEqual([800]);
    expect(recorder.requests).toBe(2);
    expect(recorder.entries.map((entry: { method: string }) => entry.method)).toEqual(['POST', 'GET']);
    let refusal: { code?: string } | null = null;
    try { await recorder.fetch('https://example.com/x'); } catch (error) { refusal = error as { code?: string }; }
    expect(refusal?.code).toBe('ERR_PUBLIC_FETCH_POLICY');
    expect(recorder.requests).toBe(2);
    expect(isWorkdayHost('acme.wd3.myworkdayjobs.com')).toBe(true);
    expect(isWorkdayHost('acme.com')).toBe(false);
  });

  it('stops at the first 429: later requests are refused without touching the network', async () => {
    let calls = 0;
    const real = async () => { calls += 1; return new Response('', { status: calls === 2 ? 429 : 200 }); };
    const recorder = createRecordingFetch({ realFetch: real as never, ...noWait });
    await recorder.fetch(`${BASE}/job/a`);
    const second = await recorder.fetch(`${BASE}/job/b`);
    expect(second.status).toBe(429);
    expect((await recorder.stopped).reason).toBe('http-429');
    let refused = false;
    try { await recorder.fetch(`${BASE}/job/c`); } catch { refused = true; }
    expect(refused).toBe(true);
    expect(calls).toBe(2);
    expect(recorder.entries).toHaveLength(1);
  });

  it('stops at the request cap and after eight failures in a row', async () => {
    const ok = createRecordingFetch({ realFetch: (async () => new Response('{}', { status: 200 })) as never, cap: 2, ...noWait });
    await ok.fetch(`${BASE}/job/a`);
    await ok.fetch(`${BASE}/job/b`);
    let refused = false;
    try { await ok.fetch(`${BASE}/job/c`); } catch { refused = true; }
    expect(refused).toBe(true);
    expect((await ok.stopped).reason).toBe('budget');
    expect(ok.requests).toBe(2);

    const failing = createRecordingFetch({ realFetch: (async () => new Response('', { status: 500 })) as never, ...noWait });
    for (let i = 0; i < 8; i += 1) await failing.fetch(`${BASE}/job/${i}`);
    expect((await failing.stopped).reason).toBe('errors');
  });
});

describe('recordMember with the real Workday client', () => {
  it('records exactly the requests of the crawl and proves them with a replay that uses no network', async () => {
    const result = await recordMember({ entry: ENTRY, crawl: () => crawl(), stageDir: dir, ...noWait });
    // 2 listing pages (2 + 1 postings) and 3 details.
    expect(requests).toHaveLength(5);
    expect(result.requests).toBe(5);
    expect(result.jobs).toBe(3);
    expect(result.complete).toBe(true);
    expect(result.stop).toBeNull();
    const store = await readResidentialPageStore({ member: 'acme', dir });
    expect(store.complete).toBe(true);
    expect(store.entries.size).toBe(5);
    expect(store.family).toBe('workday');

    requests.length = 0;
    const replay = await replayCrawl({ entry: ENTRY, stageDir: dir, crawl: () => crawl() });
    expect(replay).toMatchObject({ hits: 5, misses: 0, networkAttempts: 0, jobs: 3, error: null });
    expect(requests).toHaveLength(0);
  });

  it('marks the store partial when the replay finds a request the first pass did not make', async () => {
    let pass = 0;
    const result = await recordMember({
      entry: ENTRY,
      crawl: () => crawl({ extraDetail: () => (pass += 1) > 1 }),
      stageDir: dir,
      ...noWait,
    });
    expect(result.complete).toBe(false);
    const store = await readResidentialPageStore({ member: 'acme', dir });
    expect(store.complete).toBe(false);
    expect(store.entries.size).toBe(5);
  });

  it('stops at the first 429, keeps what it recorded as a PARTIAL store and sends nothing more', async () => {
    respond = (call) => (call.url.endsWith('Role_R2') ? new Response('', { status: 429, headers: { 'retry-after': '30' } }) : workdayServer(call));
    const result = await recordMember({ entry: ENTRY, crawl: () => crawl(), stageDir: dir, ...noWait });
    expect(result.stop?.reason).toBe('http-429');
    expect(result.complete).toBe(false);
    const sentAtStop = requests.length;
    expect(requests.some((call) => call.url.endsWith('Role_R2'))).toBe(true);
    expect(requests.filter((call) => call.url.endsWith('Role_R2'))).toHaveLength(1);
    // Listing page 1, the first detail and the 429 itself: nothing after it.
    expect(sentAtStop).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests).toHaveLength(sentAtStop);
    const store = await readResidentialPageStore({ member: 'acme', dir });
    expect(store.complete).toBe(false);
    expect(store.entries.size).toBe(2);
  });

  it('is not complete when a request answered with an error status, even if the crawl went on', async () => {
    respond = (call) => (call.url.endsWith('Role_R3') ? new Response('{}', { status: 404 }) : workdayServer(call));
    const result = await recordMember({ entry: ENTRY, crawl: () => crawl(), stageDir: dir, ...noWait });
    expect(result.stop).toBeNull();
    expect(result.complete).toBe(false);
    expect(result.recorder.byStatus[404]).toBe(1);
  });
});

describe('refresh, partial uploads and the budget of the whole giro', () => {
  const NOW = Date.parse('2026-12-16T19:00:00Z');
  const pointer = (fetchedAt: string, extra: Record<string, unknown> = {}) => ({ format: 'page-store/1', complete: true, fetchedAt, host: 'mac-test', ...extra });

  it('skips when the complete store on GCS is younger than refreshHours, not otherwise', () => {
    expect(shouldSkipRefresh({ pointer: pointer('2026-12-16T07:00:00Z'), now: NOW, refreshHours: 20 }).skip).toBe(true);
    expect(shouldSkipRefresh({ pointer: pointer('2026-12-15T07:00:00Z'), now: NOW, refreshHours: 20 }).skip).toBe(false);
    expect(shouldSkipRefresh({ pointer: pointer('2026-12-16T07:00:00Z', { complete: false }), now: NOW, refreshHours: 20 }).skip).toBe(false);
    expect(shouldSkipRefresh({ pointer: pointer('2026-12-16T07:00:00Z', { format: undefined }), now: NOW, refreshHours: 20 }).skip).toBe(false);
    expect(shouldSkipRefresh({ pointer: pointer('2026-12-17T07:00:00Z'), now: NOW, refreshHours: 20 }).skip).toBe(false);
    expect(shouldSkipRefresh({ pointer: null, now: NOW, refreshHours: 20 }).skip).toBe(false);
  });

  it('never overwrites a still-usable complete store with a partial one', () => {
    expect(shouldUploadPartial({ pointer: pointer('2026-12-16T07:00:00Z'), now: NOW, entries: 3 }).upload).toBe(false);
    expect(shouldUploadPartial({ pointer: pointer('2026-12-14T07:00:00Z'), now: NOW, entries: 3 }).upload).toBe(true);
    expect(shouldUploadPartial({ pointer: pointer('2026-12-16T07:00:00Z', { complete: false }), now: NOW, entries: 3 }).upload).toBe(true);
    expect(shouldUploadPartial({ pointer: null, now: NOW, entries: 0 }).upload).toBe(false);
  });

  it('counts the requests of every member against the budget file of the giro', () => {
    const file = path.join(dir, 'budget.json');
    expect(readBudget(file)).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ limit: 100, used: 30 }));
    expect(readBudget(file)).toEqual({ limit: 100, used: 30, remaining: 70 });
    addToBudget(file, 25);
    expect(readBudget(file)).toEqual({ limit: 100, used: 55, remaining: 45 });
    addToBudget(file, 500);
    expect(readBudget(file)?.remaining).toBe(0);
    expect(readBudget('')).toBeNull();
  });

  it('parses the command line and rejects what it does not know', () => {
    expect(parseArgs(['--member', 'roche', '--dry-run', '--out', '/tmp/x', '--max-requests', '40', '--force', '--no-verify'])).toMatchObject({
      member: 'roche', dryRun: true, out: '/tmp/x', maxRequests: 40, force: true, verify: false,
    });
    expect(() => parseArgs(['--nope'])).toThrow();
    expect(() => parseArgs(['--max-requests', '0.5'])).toThrow();
    expect(EXIT.challenge).toBe(3);
  });
});
