import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPageStoreEntry, writePageStoreFiles } from '../scripts/lib/residential-page-store.mjs';
import {
  createResidentialStoreGate,
  isCompleteStoreResponse,
  setResidentialStoreGate,
  withResidentialStore,
} from '../scripts/lib/residential-store-gate.mjs';
import { clearPoliteFetchStateForTests, politeFetch } from '../scripts/lib/prospector/polite-fetch.mjs';
import { createSpecUrlPolicy } from '../scripts/lib/prospector/public-fetch-policy.mjs';
import { fetchRuntimePage, runSpecInProduction } from '../scripts/lib/prospector/spec-crawler.mjs';

// A page served from the residential page-store was read by a residential IP: when its listing is empty the
// clean-IP rescue (Jina, browser) from the VM cannot see more, so it must not be attempted. Without the store,
// or with a miss, or with a partial store, the rescue stays exactly as it was.

const SITE = 'https://employer.example';
const SEED = `${SITE}/jobs/acme`;
const FETCHED_AT = '2026-12-16T07:00:00Z';
const T0 = Date.parse('2026-12-16T12:00:00.000Z');
// A 200 page with no vacancy link and no stable challenge marker: the shape the opt-in rescue exists for.
const EMPTY_PAGE = '<html><head><title>Acme</title></head><body><p>Keine offenen Stellen im Moment.</p></body></html>';
const LISTING = `<a href="/jobs/acme/detail/1">Platform Engineer</a>${' listing'.repeat(60)}`;
const SPEC = {
  companyKey: 'acme-example', companyName: 'Acme', companyHost: 'employer.example',
  mode: 'template', seedUrls: [SEED], detailTemplate: '/jobs/acme/detail/*',
  rescueOnEmptyListing: true,
} as any;

let dir: string;
let logs: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-served-no-rescue-'));
  logs = [];
  clearPoliteFetchStateForTests();
});

afterEach(() => {
  setResidentialStoreGate(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

type Row = { url: string; status?: number; text?: string };
function writeStore(rows: Row[], { complete = true } = {}) {
  const entries = rows.map((row) => buildPageStoreEntry({
    method: 'GET', url: row.url, status: row.status ?? 200, text: row.text ?? '', contentType: 'text/html; charset=utf-8',
  }));
  writePageStoreFiles({ stageDir: dir, member: 'acme-example', family: 'http', fetchedAt: FETCHED_AT, complete, requests: entries.length, entries });
}

function gate(member = 'acme-example') {
  return createResidentialStoreGate({
    family: 'http',
    env: { JOBS_RESIDENTIAL_MEMBER: member, JOBS_RESIDENTIAL_SNAPSHOT_DIR: dir },
    loadMembers: () => [{ member: 'acme-example', family: 'http' }],
    now: () => T0,
    log: (line: string) => { logs.push(line); },
    registerExit: false,
  });
}

function plain(url: string, body: string, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html' } });
}

function harness() {
  const network = vi.fn(async (input: string) => {
    const url = String(input);
    if (url.endsWith('/robots.txt')) return plain(url, 'User-agent: *\nAllow: /');
    if (url === SEED) return plain(url, EMPTY_PAGE);
    throw new Error(`unexpected network URL ${url}`);
  });
  const jinaFetchImpl = vi.fn(async (url: string) => plain(url, EMPTY_PAGE));
  const browserFetchImpl = vi.fn(async () => EMPTY_PAGE);
  const run = (spec = SPEC) => runSpecInProduction(spec, {
    fetchImpl: network as never,
    jinaFetchImpl: jinaFetchImpl as never,
    browserFetchImpl,
    jinaRetries: 0,
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    sleepImpl: async () => {},
    jinaSleepImpl: async () => {},
  } as never);
  return { network, jinaFetchImpl, browserFetchImpl, run };
}

describe('empty listing rescue and the residential page-store', () => {
  it('a complete store serving the empty listing: no Jina call, no browser attempt, no network', async () => {
    writeStore([{ url: `${SITE}/robots.txt`, status: 404 }, { url: SEED, text: EMPTY_PAGE }]);
    const g = gate();
    setResidentialStoreGate(g);
    const h = harness();

    await expect(h.run()).resolves.toEqual([]);

    expect(h.jinaFetchImpl).not.toHaveBeenCalled();
    expect(h.browserFetchImpl).not.toHaveBeenCalled();
    expect(h.network).not.toHaveBeenCalled();
    expect(g.counters).toMatchObject({ hits: 2, misses: 0 });
  });

  it('keeps the typed empty outcome of the spec: the skipped rescue does not turn a zero into a proof', async () => {
    writeStore([{ url: `${SITE}/robots.txt`, status: 404 }, { url: SEED, text: EMPTY_PAGE }]);
    setResidentialStoreGate(gate());
    const h = harness();

    const rows = await h.run({ ...SPEC, emptyListingOutcome: 'anti_bot_block' });

    expect(rows).toHaveLength(0);
    expect((rows as any).authoritativeEmptyEvidence).toBeUndefined();
    expect(h.jinaFetchImpl).not.toHaveBeenCalled();
    expect(h.browserFetchImpl).not.toHaveBeenCalled();
  });

  it('no store: the rescue runs as before (one Jina call, then the browser)', async () => {
    setResidentialStoreGate(null);
    const h = harness();

    await h.run();

    expect(h.network).toHaveBeenCalledWith(SEED, expect.anything());
    expect(h.jinaFetchImpl).toHaveBeenCalledTimes(1);
    expect(h.browserFetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a complete store that misses the listing page: the page comes from the network and the rescue is unchanged', async () => {
    writeStore([{ url: `${SITE}/robots.txt`, status: 404 }, { url: `${SITE}/jobs/other`, text: EMPTY_PAGE }]);
    const g = gate();
    setResidentialStoreGate(g);
    const h = harness();

    await h.run();

    expect(h.network).toHaveBeenCalledWith(SEED, expect.anything());
    expect(g.counters.misses).toBeGreaterThanOrEqual(1);
    expect(h.jinaFetchImpl).toHaveBeenCalledTimes(1);
    expect(h.browserFetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a partial store serves the page but does not count as a clean read: the rescue is unchanged', async () => {
    writeStore([{ url: `${SITE}/robots.txt`, status: 404 }, { url: SEED, text: EMPTY_PAGE }], { complete: false });
    setResidentialStoreGate(gate());
    const h = harness();

    await h.run();

    expect(h.network).not.toHaveBeenCalled();
    expect(h.jinaFetchImpl).toHaveBeenCalledTimes(1);
    expect(h.browserFetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a process whose member has no store gate (another member): the store is not read and the rescue is unchanged', async () => {
    writeStore([{ url: `${SITE}/robots.txt`, status: 404 }, { url: SEED, text: EMPTY_PAGE }]);
    setResidentialStoreGate(gate('someone-else'));
    const h = harness();

    await h.run();

    expect(h.network).toHaveBeenCalledWith(SEED, expect.anything());
    expect(h.jinaFetchImpl).toHaveBeenCalledTimes(1);
  });

  it('the partial-listing browser rescue is kept on a complete-store page: the store may hold only a subset of the vacancies', async () => {
    const partialSpec = { ...SPEC, rescueOnEmptyListing: false, rescueOnPartialListing: true, sampleVacancyCount: 3 };
    const makeNetwork = () => vi.fn(async (input: string) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return plain(url, 'User-agent: *\nAllow: /');
      if (url === SEED) return plain(url, LISTING);
      return plain(url, '<h1>Platform Engineer</h1>', 404);
    });
    const run = (network: any, browserFetchImpl: any) => runSpecInProduction(partialSpec, {
      fetchImpl: network, browserFetchImpl, jinaRetries: 0, retries: 0,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepImpl: async () => {}, jinaSleepImpl: async () => {},
    } as never).catch(() => []);

    const withoutStore = vi.fn(async () => LISTING);
    await run(makeNetwork(), withoutStore);
    expect(withoutStore).toHaveBeenCalledTimes(1);

    writeStore([{ url: `${SITE}/robots.txt`, status: 404 }, { url: SEED, text: LISTING }]);
    setResidentialStoreGate(gate());
    const withStore = vi.fn(async () => LISTING);
    await run(makeNetwork(), withStore);
    expect(withStore).toHaveBeenCalledTimes(1);
  });
});

describe('the store-served signal comes from the residential layer, not from the response', () => {
  const policy = () => createSpecUrlPolicy({ seedUrls: [SEED] }, { lookupImpl: (async () => [{ address: '203.0.113.9', family: 4 }]) as never });

  it('politeFetch flags a page read from a complete store, and only that', async () => {
    writeStore([{ url: `${SITE}/robots.txt`, status: 404 }, { url: SEED, text: 'listing' }]);
    setResidentialStoreGate(gate());
    const urlPolicy = policy();
    const network = vi.fn(async () => plain(SEED, 'from network'));
    const hit = await politeFetch(SEED, { urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl: network as never, sleepImpl: async () => {} });
    expect(hit).toMatchObject({ ok: true, body: 'listing', servedFromResidentialStore: true });
    const miss = await politeFetch(`${SITE}/jobs/new`, { urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl: network as never, sleepImpl: async () => {} });
    expect(miss.body).toBe('from network');
    expect(miss).not.toHaveProperty('servedFromResidentialStore');
    await urlPolicy.dispatcher.close();
  });

  it('a network response claiming to come from the store is not flagged, and a partial store never flags', async () => {
    const spoof = new Response('x', { headers: { 'x-residential-store': 'complete' } });
    expect(isCompleteStoreResponse(spoof)).toBe(false);
    expect(isCompleteStoreResponse(undefined)).toBe(false);

    writeStore([{ url: SEED, text: 'listing' }], { complete: false });
    const fetched = withResidentialStore((async () => plain(SEED, 'net')) as never, { gate: gate() });
    const served = await fetched(SEED);
    expect(await served.text()).toBe('listing');
    expect(isCompleteStoreResponse(served)).toBe(false);
  });

  it('the flag survives the real path: stored redirect chain, withNetworkTimeout adapter and fetchRuntimePage', async () => {
    const entries = [
      buildPageStoreEntry({ method: 'GET', url: `${SITE}/robots.txt`, status: 404, text: '', contentType: 'text/html' }),
      buildPageStoreEntry({ method: 'GET', url: `${SITE}/jobs/acme-old`, status: 301, text: '', contentType: 'text/html', location: SEED }),
      buildPageStoreEntry({ method: 'GET', url: SEED, status: 200, text: 'listing', contentType: 'text/html' }),
    ];
    writePageStoreFiles({ stageDir: dir, member: 'acme-example', family: 'http', fetchedAt: FETCHED_AT, complete: true, requests: 3, entries });
    setResidentialStoreGate(gate());
    const urlPolicy = policy();
    const network = vi.fn(async () => plain(SEED, 'from network'));
    const runtime = { fetchImpl: network, sleepImpl: async () => {}, retries: 0 };

    const page = await fetchRuntimePage(`${SITE}/jobs/acme-old`, urlPolicy, runtime as never);

    expect(page).toMatchObject({ ok: true, body: 'listing', servedFromResidentialStore: true });
    expect(network).not.toHaveBeenCalled();
    await urlPolicy.dispatcher.close();
  });

  it('a redirect read from the store that lands on a page the store lacks is not flagged', async () => {
    const entries = [
      buildPageStoreEntry({ method: 'GET', url: `${SITE}/robots.txt`, status: 404, text: '', contentType: 'text/html' }),
      buildPageStoreEntry({ method: 'GET', url: `${SITE}/jobs/acme-old`, status: 301, text: '', contentType: 'text/html', location: SEED }),
    ];
    writePageStoreFiles({ stageDir: dir, member: 'acme-example', family: 'http', fetchedAt: FETCHED_AT, complete: true, requests: 2, entries });
    setResidentialStoreGate(gate());
    const urlPolicy = policy();
    const network = vi.fn(async () => plain(SEED, 'from network'));

    const page = await fetchRuntimePage(`${SITE}/jobs/acme-old`, urlPolicy, { fetchImpl: network, sleepImpl: async () => {}, retries: 0 } as never);

    expect(page.body).toBe('from network');
    expect(page).not.toHaveProperty('servedFromResidentialStore');
    await urlPolicy.dispatcher.close();
  });
});
