import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPageStoreEntry, writePageStoreFiles } from '../scripts/lib/residential-page-store.mjs';
import {
  createResidentialStoreGate,
  residentialStoreServes,
  responseFromStoreEntry,
  setResidentialStoreGate,
  withResidentialStore,
} from '../scripts/lib/residential-store-gate.mjs';
import { createWorkdayStoreGate } from '../scripts/lib/workday-residential-store.mjs';
import { clearPoliteFetchStateForTests, politeFetch } from '../scripts/lib/prospector/polite-fetch.mjs';
import { createSpecUrlPolicy } from '../scripts/lib/prospector/public-fetch-policy.mjs';

const T0 = Date.parse('2026-12-16T12:00:00.000Z');
const FETCHED_AT = '2026-12-16T07:00:00Z';
const SITE = 'https://jobs.acme-example.ch';

let dir: string;
let logs: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'residential-store-gate-test-'));
  logs = [];
  clearPoliteFetchStateForTests();
});

afterEach(() => {
  setResidentialStoreGate(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

type Row = { url: string; status?: number; text?: string; contentType?: string; location?: string };
function writeStore(rows: Row[], { complete = true, member = 'acme-site' } = {}) {
  const entries = rows.map((row) => buildPageStoreEntry({
    method: 'GET', url: row.url, status: row.status ?? 200, text: row.text ?? '', contentType: row.contentType ?? 'text/html; charset=utf-8', location: row.location,
  }));
  writePageStoreFiles({ stageDir: dir, member, family: 'http', fetchedAt: FETCHED_AT, complete, requests: entries.length, entries });
}

function gate(opts: { family?: string; env?: Record<string, string>; members?: Array<{ member: string; family?: string }>; onHealthy?: (tenant: string) => void } = {}) {
  return createResidentialStoreGate({
    family: opts.family ?? 'http',
    env: { JOBS_HOUSEKEEPING_SCOPE: 'acme-site', JOBS_RESIDENTIAL_SNAPSHOT_DIR: dir, ...(opts.env ?? {}) },
    loadMembers: () => opts.members ?? [{ member: 'acme-site', family: 'http' }],
    now: () => T0,
    log: (line: string) => { logs.push(line); },
    registerExit: false,
    ...(opts.onHealthy ? { onHealthy: opts.onHealthy } : {}),
  });
}

describe('gate for the fetch families: hit, miss and switch-off', () => {
  it('answers a hit with a Response made of status, content type, location and body, and never calls the network', async () => {
    writeStore([
      { url: `${SITE}/stellen/`, text: '<html>list</html>' },
      { url: `${SITE}/robots.txt`, status: 404, text: 'nope' },
      { url: `${SITE}/old`, status: 301, text: '', location: `${SITE}/new` },
    ]);
    const base = vi.fn(async () => new Response('network', { status: 200 }));
    const g = gate();
    const fetchWithStore = withResidentialStore(base as unknown as typeof fetch, { gate: g });
    const list = await fetchWithStore(`${SITE}/stellen/`, {});
    expect(list.status).toBe(200);
    expect(list.headers.get('content-type')).toContain('text/html');
    expect(await list.text()).toBe('<html>list</html>');
    const robots = await fetchWithStore(`${SITE}/robots.txt`, {});
    expect(robots.status).toBe(404);
    const moved = await fetchWithStore(`${SITE}/old`, { redirect: 'manual' });
    expect(moved.status).toBe(301);
    expect(moved.headers.get('location')).toBe(`${SITE}/new`);
    expect(base).not.toHaveBeenCalled();
    expect(g.counters).toMatchObject({ hits: 3, misses: 0 });
  });

  it('a request absent from the store is the path of today: one call to the real fetch, counted as a miss and logged', async () => {
    writeStore([{ url: `${SITE}/stellen/`, text: 'x' }]);
    const base = vi.fn(async () => new Response('network', { status: 200 }));
    const g = gate();
    const fetchWithStore = withResidentialStore(base as unknown as typeof fetch, { gate: g });
    const res = await fetchWithStore(`${SITE}/stellen/new-posting/`, { headers: { a: 'b' } });
    expect(await res.text()).toBe('network');
    expect(base).toHaveBeenCalledTimes(1);
    expect(base).toHaveBeenCalledWith(`${SITE}/stellen/new-posting/`, { headers: { a: 'b' } });
    expect(g.counters).toMatchObject({ hits: 0, misses: 1 });
    expect(logs.some((line) => line.includes('[residential-page-store] acme-site: miss GET'))).toBe(true);
    g.summary();
    expect(logs.at(-1)).toContain('0 hits, 1 misses');
  });

  it('is the very same function when the gate is off: no member, switched off, other family, member not registered', () => {
    writeStore([{ url: `${SITE}/x` }]);
    const base = vi.fn() as unknown as typeof fetch;
    expect(withResidentialStore(base, { gate: gate({ env: { JOBS_HOUSEKEEPING_SCOPE: '' } }) })).toBe(base);
    expect(withResidentialStore(base, { gate: gate({ env: { JOBS_RESIDENTIAL_PAGE_STORE: '0' } }) })).toBe(base);
    expect(withResidentialStore(base, { gate: gate({ family: 'workday' }) })).toBe(base);
    expect(withResidentialStore(base, { gate: gate({ members: [{ member: 'other', family: 'http' }] }) })).toBe(base);
  });

  it('a missing, stale or unreadable store falls back to the network and says why', async () => {
    const base = vi.fn(async () => new Response('network'));
    const g = gate();
    const fetchWithStore = withResidentialStore(base as unknown as typeof fetch, { gate: g });
    await fetchWithStore(`${SITE}/x`, {});
    expect(base).toHaveBeenCalledTimes(1);
    expect(g.counters.errors).toBe(1);
    expect(logs.join('\n')).toContain('store_missing');
    expect(logs.join('\n')).toContain('falling back to the network path');
  });

  it('a registry that cannot be read switches the gate off with a log line', () => {
    const g = createResidentialStoreGate({
      family: 'http', env: { JOBS_HOUSEKEEPING_SCOPE: 'acme-site' }, loadMembers: () => { throw new Error('boom'); }, log: (line: string) => { logs.push(line); }, registerExit: false,
    });
    expect(g.enabled()).toBe(false);
    expect(logs[0]).toContain('registry unreadable, gate off');
  });

  it('a complete store marks the site healthy once per tenant; a partial store serves hits and touches nothing', async () => {
    writeStore([{ url: `${SITE}/a` }, { url: `${SITE}/b` }], { complete: true });
    const healthy = vi.fn();
    const complete = gate({ onHealthy: healthy });
    await complete.lookup({ tenant: 't1', url: `${SITE}/a` });
    await complete.lookup({ tenant: 't1', url: `${SITE}/b` });
    await complete.lookup({ tenant: 't2', url: `${SITE}/a` });
    expect(healthy.mock.calls.map((call) => call[0])).toEqual(['t1', 't2']);

    writeStore([{ url: `${SITE}/a` }], { complete: false });
    const partialHealthy = vi.fn();
    const partial = gate({ onHealthy: partialHealthy });
    expect((await partial.lookup({ tenant: 't1', url: `${SITE}/a` })).hit).toBe(true);
    expect((await partial.lookup({ tenant: 't1', url: `${SITE}/b` })).hit).toBe(false);
    expect(partialHealthy).not.toHaveBeenCalled();
  });

  it('serves() looks without counting, and a body that is not text goes to the network untouched', async () => {
    writeStore([{ url: `${SITE}/a` }]);
    const g = gate();
    expect(await g.serves({ url: `${SITE}/a` })).toBe(true);
    expect(await g.serves({ url: `${SITE}/zzz` })).toBe(false);
    expect(g.counters).toMatchObject({ hits: 0, misses: 0 });
    setResidentialStoreGate(g);
    expect(await residentialStoreServes({ url: `${SITE}/a` })).toBe(true);
    const base = vi.fn(async () => new Response('n'));
    const f = withResidentialStore(base as unknown as typeof fetch, { gate: g });
    await f(`${SITE}/a`, { method: 'POST', body: new Uint8Array([1]) });
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('the Workday gate and the generic gate are one implementation: the same store, the same log line, a family apart', async () => {
    writeStore([{ url: `${SITE}/a`, text: '{"ok":true}', contentType: 'application/json' }], { member: 'acme-site' });
    const wd = createWorkdayStoreGate({
      env: { JOBS_HOUSEKEEPING_SCOPE: 'acme-site', JOBS_RESIDENTIAL_SNAPSHOT_DIR: dir },
      loadMembers: () => [{ member: 'acme-site', family: 'workday' }], now: () => T0, log: (line: string) => { logs.push(line); }, registerExit: false,
    });
    const served = await wd.lookup({ tenant: 't', url: `${SITE}/a` });
    expect(served).toMatchObject({ hit: true, data: { ok: true }, complete: true });
    expect(logs[0]).toMatch(/^\[residential-page-store\] acme-site: store runs\//);
  });

  it('responseFromStoreEntry builds a body-less Response for statuses that forbid a body', () => {
    expect(responseFromStoreEntry({ status: 304, text: '' }).status).toBe(304);
    expect(responseFromStoreEntry({ status: 204, text: '' }).status).toBe(204);
  });
});

describe('polite transport with the store in front', () => {
  const policy = () => createSpecUrlPolicy({ seedUrls: [`${SITE}/stellen/`] }, { lookupImpl: (async () => [{ address: '203.0.113.9', family: 4 }]) as never });

  it('a complete store means zero network requests and no wait for the host slot, robots.txt included', async () => {
    writeStore([
      { url: `${SITE}/robots.txt`, status: 404, text: '' },
      { url: `${SITE}/stellen/`, text: '<a href="/stellen/a/">a</a>' },
      { url: `${SITE}/stellen/a/`, text: 'detail' },
    ]);
    setResidentialStoreGate(gate());
    const network = vi.fn(async () => new Response('network'));
    const sleepImpl = vi.fn(async () => {});
    const urlPolicy = policy();
    const list = await politeFetch(`${SITE}/stellen/`, { urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl: network as never, sleepImpl, hostDelayMs: 5000 });
    const detail = await politeFetch(`${SITE}/stellen/a/`, { urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl: network as never, sleepImpl, hostDelayMs: 5000 });
    expect(list).toMatchObject({ ok: true, status: 200 });
    expect(list.body).toContain('/stellen/a/');
    expect(detail.body).toBe('detail');
    expect(network).not.toHaveBeenCalled();
    expect(sleepImpl).not.toHaveBeenCalled();
    await urlPolicy.dispatcher.close();
  });

  it('a 403 on robots.txt stored in the store is served as a hit: allowed, zero network, listing still served', async () => {
    writeStore([
      { url: `${SITE}/robots.txt`, status: 403, text: '<html>Forbidden</html>' },
      { url: `${SITE}/stellen/`, text: 'listing' },
    ]);
    const g = gate();
    setResidentialStoreGate(g);
    const network = vi.fn(async () => new Response('network'));
    const urlPolicy = policy();
    const result = await politeFetch(`${SITE}/stellen/`, { urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl: network as never, sleepImpl: async () => {} });
    expect(result).toMatchObject({ ok: true, body: 'listing' });
    expect(network).not.toHaveBeenCalled();
    expect(g.counters).toMatchObject({ hits: 2, misses: 0 });
    await urlPolicy.dispatcher.close();
  });

  it('a stored redirect is followed by the transport from the store, still without network', async () => {
    writeStore([
      { url: `${SITE}/robots.txt`, status: 404 },
      { url: `${SITE}/stellen`, status: 301, location: `${SITE}/stellen/` },
      { url: `${SITE}/stellen/`, text: 'listing' },
    ]);
    setResidentialStoreGate(gate());
    const network = vi.fn(async () => new Response('network'));
    const urlPolicy = policy();
    const result = await politeFetch(`${SITE}/stellen`, { urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl: network as never, sleepImpl: async () => {} });
    expect(result.body).toBe('listing');
    expect(network).not.toHaveBeenCalled();
    await urlPolicy.dispatcher.close();
  });

  it('a page the store lacks costs exactly one request, with its own wait; the stored robots.txt is not asked again', async () => {
    writeStore([{ url: `${SITE}/robots.txt`, status: 404 }, { url: `${SITE}/stellen/`, text: 'listing' }], { complete: false });
    const g = gate();
    setResidentialStoreGate(g);
    const network = vi.fn(async () => new Response('fresh', { status: 200 }));
    const urlPolicy = policy();
    const result = await politeFetch(`${SITE}/stellen/new/`, { urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl: network as never, sleepImpl: async () => {} });
    expect(result.body).toBe('fresh');
    expect(network).toHaveBeenCalledTimes(1);
    expect((network.mock.calls[0] as unknown[])[0]).toBe(`${SITE}/stellen/new/`);
    expect(g.counters).toMatchObject({ hits: 1, misses: 1 });
    await urlPolicy.dispatcher.close();
  });
});

describe('the hits/misses summary reaches the log however the process ends', () => {
  const summaries = () => logs.filter((line) => line.includes(' hits, ') && line.includes(' misses '));

  it('is written every `progressEvery` requests, so a log that ends abruptly still shows the counts', async () => {
    writeStore([{ url: `${SITE}/a` }, { url: `${SITE}/b` }]);
    const g = createResidentialStoreGate({
      family: 'http', env: { JOBS_HOUSEKEEPING_SCOPE: 'acme-site', JOBS_RESIDENTIAL_SNAPSHOT_DIR: dir }, loadMembers: () => [{ member: 'acme-site', family: 'http' }],
      now: () => T0, log: (line: string) => { logs.push(line); }, registerExit: false, progressEvery: 2,
    });
    await g.lookup({ url: `${SITE}/a` });
    expect(summaries()).toHaveLength(0);
    await g.lookup({ url: `${SITE}/b` });
    await g.lookup({ url: `${SITE}/zzz` });
    await g.lookup({ url: `${SITE}/zzz2` });
    expect(summaries().map((line) => /(\d+) hits, (\d+) misses/.exec(line)?.slice(1).join('/'))).toEqual(['2/0', '2/2']);
  });

  it('is written at beforeExit and at exit, once for identical counts, through the final writer', async () => {
    writeStore([{ url: `${SITE}/a` }]);
    const target = new EventEmitter();
    const finals: string[] = [];
    const g = createResidentialStoreGate({
      family: 'http', env: { JOBS_HOUSEKEEPING_SCOPE: 'acme-site', JOBS_RESIDENTIAL_SNAPSHOT_DIR: dir }, loadMembers: () => [{ member: 'acme-site', family: 'http' }],
      now: () => T0, log: (line: string) => { logs.push(line); }, finalWrite: (line: string) => { finals.push(line); }, exitTarget: target as never, progressEvery: 0,
    });
    await g.lookup({ url: `${SITE}/a` });
    target.emit('beforeExit');
    target.emit('exit');
    expect(finals).toHaveLength(1);
    expect(finals[0]).toContain('1 hits, 0 misses');
    // a lookup after beforeExit (the loop woke up again) changes the counts: the exit line is a new one
    await g.lookup({ url: `${SITE}/nope` });
    target.emit('beforeExit');
    expect(finals).toHaveLength(2);
    expect(finals[1]).toContain('1 hits, 1 misses');
  });

  it('survives process.exit() with stdout on a pipe holding a large queued write (measured: console.log alone loses it)', () => {
    const fresh = new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const entries = ['a', 'b', 'c'].map((name) => buildPageStoreEntry({ method: 'GET', url: `${SITE}/${name}`, status: 200, text: name, contentType: 'text/html' }));
    writePageStoreFiles({ stageDir: dir, member: 'acme-site', family: 'http', fetchedAt: fresh, complete: true, requests: 3, entries });
    const gateUrl = pathToFileURL(path.resolve(import.meta.dirname, '..', 'scripts/lib/residential-store-gate.mjs')).href;
    const script = `
      import { createResidentialStoreGate } from ${JSON.stringify(gateUrl)};
      const gate = createResidentialStoreGate({ family: 'http', env: { JOBS_HOUSEKEEPING_SCOPE: 'acme-site', JOBS_RESIDENTIAL_SNAPSHOT_DIR: ${JSON.stringify(dir)} }, loadMembers: () => [{ member: 'acme-site', family: 'http' }] });
      for (const name of ['a', 'b', 'c', 'missing']) await gate.lookup({ url: ${JSON.stringify(SITE)} + '/' + name });
      console.log('x'.repeat(200000));
      process.exit(0);
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', maxBuffer: 50_000_000 });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const lines = result.stdout.split('\n').filter((line) => line.startsWith('[residential-page-store]'));
    expect(lines.some((line) => line.includes('3 hits, 1 misses (network only for the misses'))).toBe(true);
  });
});
