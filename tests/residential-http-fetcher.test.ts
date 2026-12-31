import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readResidentialPageStore } from '../scripts/lib/residential-page-store.mjs';
import { chromeUserAgent } from '../scripts/lib/stealth-browser.mjs';
import { pageStoreKey } from '../scripts/lib/residential-page-store.mjs';
import { createRecordingFetch, STORE_STATUS_HTTP } from '../scripts/lib/residential-recording-fetch.mjs';
import { loadResidentialMembers, parseResidentialMembers } from '../scripts/residential/members.mjs';
import { withResidentialStore } from '../scripts/lib/residential-store-gate.mjs';
import { isDeclaredHost, recordMember, replayCrawl } from '../scripts/residential/page-store.mjs';

const SITE = 'https://jobs.acme-example.ch';
const ENTRY = {
  member: 'acme-site', fetcher: 'scripts/residential/page-store.mjs', family: 'http', sparse: [],
  hosts: ['jobs.acme-example.ch'], crawl: { module: 'x', export: 'y' },
};
// The http profile records over the real undici fetch: the test puts the invented server in its place.
const noWait = { minIntervalMs: 0, sleep: async () => {}, realFetch: (async (input: string) => { requests.push(String(input)); return respond(String(input)); }) as never };

let dir: string;
let requests: string[];
let respond: (url: string) => Response;

const html = (text: string, init: ResponseInit = {}) => new Response(text, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

function server(url: string) {
  const { pathname } = new URL(url);
  if (pathname === '/robots.txt') return new Response('', { status: 404, headers: { 'content-type': 'text/plain' } });
  if (pathname === '/stellen') return new Response('', { status: 301, headers: { location: `${SITE}/stellen/` } });
  if (pathname === '/stellen/') return html('<a href="/stellen/a/">a</a><a href="/stellen/gone/">g</a>');
  if (pathname === '/stellen/a/') return html('Posting A');
  if (pathname === '/stellen/gone/') return new Response('gone', { status: 410, headers: { 'content-type': 'text/html' } });
  return new Response('?', { status: 404, headers: { 'content-type': 'text/html' } });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-fetcher-test-'));
  requests = [];
  respond = server;
  vi.stubGlobal('fetch', async () => { throw new Error('the crawl must go through the recorder'); });
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A crawl as the SBB/prospector ones: robots, a listing that redirects, one detail, one detail that is gone. */
async function crawl() {
  const fetch = withResidentialStore(globalThis.fetch);
  await fetch(`${SITE}/robots.txt`);
  const moved = await fetch(`${SITE}/stellen`, { redirect: 'manual' });
  const listing = await fetch(String(moved.headers.get('location')));
  const text = await listing.text();
  const jobs: string[] = [];
  for (const [, href] of text.matchAll(/href="([^"]+)"/g)) {
    const res = await fetch(`${SITE}${href}`);
    if (res.status === 200) jobs.push(await res.text());
  }
  return jobs;
}

describe('recording for the http family', () => {
  it('stores 2xx, 3xx with location, 404 and 410 as definitive answers and proves them with a replay with no network', async () => {
    const result = await recordMember({ entry: ENTRY, crawl: () => crawl(), stageDir: dir, ...noWait });
    expect(requests).toHaveLength(5);
    expect(result).toMatchObject({ requests: 5, jobs: 1, complete: true, stop: null });
    const store = await readResidentialPageStore({ member: 'acme-site', dir });
    expect(store).toMatchObject({ complete: true, family: 'http' });
    expect(store.entries.size).toBe(5);
    const statuses = [...store.entries.values()].map((entry: { status: number }) => entry.status).sort();
    expect(statuses).toEqual([200, 200, 301, 404, 410]);
    const redirect = [...store.entries.values()].find((entry: { status: number }) => entry.status === 301);
    expect(redirect.location).toBe(`${SITE}/stellen/`);

    requests.length = 0;
    const replay = await replayCrawl({ entry: ENTRY, stageDir: dir, crawl: () => crawl() });
    expect(replay).toMatchObject({ hits: 5, misses: 0, networkAttempts: 0, jobs: 1, error: null });
    expect(requests).toHaveLength(0);
  });

  it('a 403 stops the run at once: nothing after it reaches the network and the store is partial', async () => {
    respond = (url) => (url.endsWith('/stellen/') ? new Response('', { status: 403 }) : server(url));
    const result = await recordMember({ entry: ENTRY, crawl: () => crawl(), stageDir: dir, ...noWait });
    expect(result.stop?.reason).toBe('http-403');
    expect(result.complete).toBe(false);
    const sent = requests.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests).toHaveLength(sent);
    const store = await readResidentialPageStore({ member: 'acme-site', dir });
    expect(store.complete).toBe(false);
    expect([...store.entries.values()].every((entry: { status: number }) => entry.status !== 403)).toBe(true);
  });

  it('the request cap yields a partial store that serves what it has', async () => {
    const result = await recordMember({ entry: ENTRY, crawl: () => crawl(), stageDir: dir, cap: 3, ...noWait });
    expect(result.stop?.reason).toBe('budget');
    expect(result.complete).toBe(false);
    expect(requests).toHaveLength(3);
    const store = await readResidentialPageStore({ member: 'acme-site', dir });
    expect(store.entries.size).toBe(3);
  });

  it('says why the source gave no answer, and records nothing', async () => {
    const lines: string[] = [];
    const silent = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
    const result = await recordMember({
      entry: ENTRY, crawl: () => crawl(), stageDir: dir, ...noWait,
      realFetch: (async () => { throw silent; }) as never, log: (line: string) => { lines.push(line); },
    });
    expect(result).toMatchObject({ requests: 1, complete: false, entries: [] });
    expect(result.recorder.networkErrorKinds).toEqual({ timeout: 1 });
    expect(lines.join('\n')).toContain('richieste senza risposta {"timeout":1}');
  });

  it('refuses a host that the member did not declare, and the store is not complete', async () => {
    const crawlForeign = async () => { await fetch(`${SITE}/stellen/`); try { await fetch('https://tracker.example.net/x'); } catch { /* refused */ } return []; };
    const result = await recordMember({ entry: ENTRY, crawl: crawlForeign, stageDir: dir, ...noWait });
    expect(requests).toEqual([`${SITE}/stellen/`]);
    expect(result.complete).toBe(false);
    expect(result.recorder.foreignHosts).toEqual({ 'tracker.example.net': 1 });
  });

  it('declared hosts include their subdomains and nothing that merely ends with the same letters', () => {
    const hosts = ENTRY.hosts;
    expect(isDeclaredHost('jobs.acme-example.ch', hosts)).toBe(true);
    expect(isDeclaredHost('cdn.jobs.acme-example.ch', hosts)).toBe(true);
    expect(isDeclaredHost('evil-jobs.acme-example.ch', hosts)).toBe(false);
    expect(isDeclaredHost('acme-example.ch', hosts)).toBe(false);
  });

  it('a body that is not text is not stored and counts as incomplete', async () => {
    const recorder = createRecordingFetch({
      realFetch: (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'application/pdf' } })) as never,
      storeStatus: STORE_STATUS_HTTP, textOnly: true, minIntervalMs: 0, sleep: async () => {}, allowedHost: () => true,
    });
    await recorder.fetch(`${SITE}/doc.pdf`);
    expect(recorder.entries).toHaveLength(0);
  });

  it('a 403 on /robots.txt stops the run by default; with tolerateRobots403 it is stored and the crawl goes on', async () => {
    respond = (url) => (url.endsWith('/robots.txt') ? new Response('blocked', { status: 403, headers: { 'content-type': 'text/html' } }) : server(url));
    const strict = await recordMember({ entry: ENTRY, crawl: () => crawl(), stageDir: dir, ...noWait });
    expect(strict.stop?.reason).toBe('http-403');
    expect(requests).toHaveLength(1);

    requests.length = 0;
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'http-fetcher-test-'));
    try {
      const lenient = await recordMember({ entry: { ...ENTRY, tolerateRobots403: true }, crawl: () => crawl(), stageDir: dir2, ...noWait });
      expect(lenient.stop).toBeNull();
      expect(requests).toHaveLength(5);
      // the robots 403 is an entry of the store and the replay counts it as a hit: the VM asks the host nothing, robots included
      expect(lenient.complete).toBe(true);
      const store = await readResidentialPageStore({ member: 'acme-site', dir: dir2 });
      expect([...store.entries.values()].map((entry: { status: number }) => entry.status)).toContain(403);
      requests.length = 0;
      const replay = await replayCrawl({ entry: { ...ENTRY, tolerateRobots403: true }, stageDir: dir2, crawl: () => crawl() });
      expect(replay).toMatchObject({ hits: 5, misses: 0, networkAttempts: 0, jobs: 1, error: null });
      expect(requests).toHaveLength(0);
      // a 403 on any other page still stops the run
      requests.length = 0;
      respond = (url) => (new URL(url).pathname.startsWith('/stellen/a') || url.endsWith('/robots.txt') ? new Response('', { status: 403 }) : server(url));
      const other = await recordMember({ entry: { ...ENTRY, tolerateRobots403: true }, crawl: () => crawl(), stageDir: dir2, ...noWait });
      expect(other.stop?.reason).toBe('http-403');
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });
});

describe('user agent of the recording run', () => {
  const BOT = 'FrontaliereTicinoBot/2.0';
  let seen: Array<{ ua: string | null; url: string }>;
  beforeEach(() => { seen = []; });
  const spy = (async (input: unknown, init?: { headers?: HeadersInit }) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    for (const [name, value] of new Headers(init?.headers)) headers.set(name, value);
    seen.push({ ua: headers.get('user-agent'), url });
    return new Response('ok', { status: 200, headers: { 'content-type': 'text/html' } });
  }) as never;

  const crawlOnce = async () => { await fetch(`${SITE}/stellen/`, { headers: { 'User-Agent': BOT, accept: 'text/html' } }); await fetch(new Request(`${SITE}/stellen/a/`, { headers: { 'user-agent': BOT } })); return []; };

  it('a member with recordUserAgent "browser" goes out with the Chrome user agent of the alten fetcher, other headers kept', async () => {
    const result = await recordMember({ entry: { ...ENTRY, recordUserAgent: 'browser' }, crawl: crawlOnce, stageDir: dir, minIntervalMs: 0, sleep: async () => {}, realFetch: spy, verify: false });
    expect(result.requests).toBe(2);
    expect(seen.map((call) => call.ua)).toEqual([chromeUserAgent(), chromeUserAgent()]);
    expect(chromeUserAgent()).toMatch(/^Mozilla\/5\.0 .*Chrome\/\d+/);
  });

  it('a member without the field, like every Workday one, keeps the user agent its crawl chose', async () => {
    await recordMember({ entry: ENTRY, crawl: crawlOnce, stageDir: dir, minIntervalMs: 0, sleep: async () => {}, realFetch: spy, verify: false });
    expect(seen.map((call) => call.ua)).toEqual([BOT, BOT]);
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'http-fetcher-test-'));
    try {
      seen = [];
      const workday = { member: 'acme', fetcher: 'scripts/residential/workday-store.mjs', family: 'workday', sparse: [], crawl: { module: 'x', export: 'y' } };
      await recordMember({ entry: workday, crawl: async () => { await fetch('https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/jobs', { method: 'POST', body: '{}', headers: { 'user-agent': BOT } }); return []; }, stageDir: dir2, minIntervalMs: 0, sleep: async () => {}, realFetch: spy, verify: false });
      expect(seen.map((call) => call.ua)).toEqual([BOT]);
    } finally { fs.rmSync(dir2, { recursive: true, force: true }); }
  });

  it('the store key does not depend on the user agent: the VM, with its own, finds the same entries', async () => {
    const dirBot = fs.mkdtempSync(path.join(os.tmpdir(), 'http-fetcher-test-'));
    try {
      await recordMember({ entry: ENTRY, crawl: crawlOnce, stageDir: dirBot, minIntervalMs: 0, sleep: async () => {}, realFetch: spy, verify: false });
      await recordMember({ entry: { ...ENTRY, recordUserAgent: 'browser' }, crawl: crawlOnce, stageDir: dir, minIntervalMs: 0, sleep: async () => {}, realFetch: spy, verify: false });
      const keys = async (d: string) => [...(await readResidentialPageStore({ member: 'acme-site', dir: d })).entries.keys()].sort();
      const browserKeys = await keys(dir);
      expect(browserKeys).toEqual(await keys(dirBot));
      expect(browserKeys).toContain(pageStoreKey({ method: 'GET', url: `${SITE}/stellen/` }));
    } finally { fs.rmSync(dirBot, { recursive: true, force: true }); }
  });

  it('the registry sets it only for stellentreff and stellenpartner, only as "browser", only for the http family', () => {
    const members = loadResidentialMembers() as Array<{ member: string; recordUserAgent?: string }>;
    expect(members.filter((member) => member.recordUserAgent).map((member) => member.member).sort()).toEqual(['stellenpartner', 'stellentreff']);
    const base = { member: 'x-site', fetcher: 'scripts/residential/page-store.mjs', family: 'http', sparse: [], hosts: ['x.example.ch'], crawl: { module: 'scripts/lib/x-job-parser.mjs', export: 'fetchAllXJobs' } };
    expect(() => parseResidentialMembers([{ ...base, recordUserAgent: 'browser' }])).not.toThrow();
    expect(() => parseResidentialMembers([{ ...base, recordUserAgent: 'chrome' }])).toThrow(/recordUserAgent/);
    expect(() => parseResidentialMembers([{ member: 'wd', fetcher: 'scripts/residential/workday-store.mjs', family: 'workday', sparse: [], crawl: base.crawl, recordUserAgent: 'browser' }])).toThrow(/solo per la famiglia http/);
  });
});

describe('registry rows for the http family', () => {
  const base = { member: 'x-site', fetcher: 'scripts/residential/page-store.mjs', family: 'http', sparse: [], hosts: ['x.example.ch'], crawl: { module: 'scripts/lib/x-job-parser.mjs', export: 'fetchAllXJobs' } };
  const problems = (member: object) => {
    try { parseResidentialMembers([member]); return []; } catch (error) { return [String((error as Error).message)]; }
  };

  it('the three declared members are there, in launcher order before the Workday ones, with their own caps', () => {
    const members = loadResidentialMembers() as Array<{ member: string; family: string; maxRequests?: number; hosts?: string[] }>;
    const names = members.map((member) => member.member);
    const sbb = names.indexOf('ffs-officine-ferrovie-federali');
    const st = names.indexOf('stellentreff');
    const sp = names.indexOf('stellenpartner');
    const firstWorkday = members.findIndex((member) => member.family === 'workday' && member.member !== 'alten');
    expect(Math.max(sbb, st, sp)).toBeLessThan(firstWorkday);
    for (const key of ['ffs-officine-ferrovie-federali', 'stellentreff', 'stellenpartner']) {
      const row = members.find((member) => member.member === key)!;
      expect(row.family).toBe('http');
      expect(row.hosts?.length).toBeGreaterThan(0);
    }
    expect(members.find((member) => member.member === 'stellentreff')!.maxRequests).toBeGreaterThan(600);
    expect(members.find((member) => member.member === 'stellenpartner')!.maxRequests).toBeGreaterThan(600);
  });

  it('only stellentreff and stellenpartner tolerate a robots.txt 403, and the flag is a boolean named tolerateRobots403', () => {
    const members = loadResidentialMembers() as Array<{ member: string; tolerateRobots403?: boolean }>;
    expect(members.filter((member) => member.tolerateRobots403).map((member) => member.member).sort()).toEqual(['stellenpartner', 'stellentreff']);
  });

  it('accepts a complete row and rejects the incomplete ones', () => {
    expect(problems(base)).toEqual([]);
    expect(problems({ ...base, hosts: undefined }).join()).toMatch(/hosts/);
    expect(problems({ ...base, crawl: undefined }).join()).toMatch(/crawl/);
    expect(problems({ ...base, hosts: ['https://x.example.ch/path'] }).join()).toMatch(/hosts/);
    expect(problems({ ...base, tolerateRobots403: 'yes' }).join()).toMatch(/tolerateRobots403/);
    expect(problems({ ...base, tolerateRobots403: true })).toEqual([]);
  });
});
