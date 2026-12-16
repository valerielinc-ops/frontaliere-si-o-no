import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../scripts/lib/residential-snapshot.mjs';
import {
  buildPageStoreEntry,
  canonicalBody,
  pageStoreKey,
  readResidentialPageStore,
  writePageStoreFiles,
} from '../scripts/lib/residential-page-store.mjs';

const FETCHED_AT = '2026-12-16T06:30:00Z';
const NOW = Date.parse('2026-12-16T09:30:00Z');
const BASE = 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External';
const LIST_BODY = JSON.stringify({ appliedFacets: { locationCountry: ['x1'] }, limit: 20, offset: 0, searchText: '' });

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'residential-page-store-test-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function entries() {
  return [
    buildPageStoreEntry({ method: 'POST', url: `${BASE}/jobs`, body: LIST_BODY, status: 200, contentType: 'application/json', text: JSON.stringify({ total: 1, jobPostings: [{ externalPath: '/job/Zurich/Role_R1' }] }) }),
    buildPageStoreEntry({ method: 'GET', url: `${BASE}/job/Zurich/Role_R1`, status: 200, contentType: 'application/json', text: JSON.stringify({ jobPostingInfo: { title: 'Role' } }) }),
  ];
}

function write(overrides: Record<string, unknown> = {}) {
  return writePageStoreFiles({ stageDir: dir, member: 'acme', family: 'workday', fetchedAt: FETCHED_AT, complete: true, requests: 2, entries: entries(), host: 'mac-test', role: 'primary', ...overrides });
}

async function outcomeOf(options: Record<string, unknown> = {}) {
  try {
    await readResidentialPageStore({ member: 'acme', dir, now: NOW, ...options });
    return 'ok';
  } catch (error) {
    return (error as { outcome?: string }).outcome ?? `unexpected:${(error as Error).message}`;
  }
}

function rewriteManifest(mutate: (manifest: Record<string, unknown>) => void) {
  const file = path.join(dir, 'runs/20261216T063000Z/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  mutate(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest));
}

describe('request key', () => {
  it('does not depend on the order of the JSON body fields', () => {
    const a = pageStoreKey({ method: 'POST', url: `${BASE}/jobs`, body: '{"limit":20,"offset":0,"appliedFacets":{"b":["2"],"a":["1"]},"searchText":""}' });
    const b = pageStoreKey({ method: 'post', url: `${BASE}/jobs`, body: '{"searchText":"","appliedFacets":{"a":["1"],"b":["2"]},"offset":0,"limit":20}' });
    expect(a).toBe(b);
  });

  it('tells apart pages, methods, facets and values inside arrays', () => {
    const page0 = pageStoreKey({ method: 'POST', url: `${BASE}/jobs`, body: '{"offset":0}' });
    expect(pageStoreKey({ method: 'POST', url: `${BASE}/jobs`, body: '{"offset":20}' })).not.toBe(page0);
    expect(pageStoreKey({ method: 'GET', url: `${BASE}/jobs` })).not.toBe(pageStoreKey({ method: 'POST', url: `${BASE}/jobs`, body: '{}' }));
    expect(pageStoreKey({ method: 'POST', url: `${BASE}/jobs`, body: '{"f":["a","b"]}' })).not.toBe(pageStoreKey({ method: 'POST', url: `${BASE}/jobs`, body: '{"f":["b","a"]}' }));
  });

  it('normalizes host case, fragment and query order, and keeps a body that is not JSON as is', () => {
    expect(pageStoreKey({ url: 'https://ACME.wd3.myworkdayjobs.com/x?b=2&a=1#frag' })).toBe(pageStoreKey({ url: 'https://acme.wd3.myworkdayjobs.com/x?a=1&b=2' }));
    expect(canonicalBody('not json')).toBe('not json');
    expect(canonicalBody('')).toBe('');
    expect(canonicalBody(undefined)).toBe('');
  });
});

describe('readResidentialPageStore (disk)', () => {
  it('reads a fresh, intact store and exposes complete, age and entries by key', async () => {
    const written = write();
    expect(written.run).toBe('runs/20261216T063000Z/');
    const store = await readResidentialPageStore({ member: 'acme', dir, now: NOW });
    expect(store.complete).toBe(true);
    expect(store.ageMs).toBe(3 * 3600 * 1000);
    expect(store.entries.size).toBe(2);
    const hit = store.entries.get(pageStoreKey({ method: 'POST', url: `${BASE}/jobs`, body: LIST_BODY }));
    expect(JSON.parse(hit.text).total).toBe(1);
    expect(store.manifest.host).toBe('mac-test');
    expect(store.manifest.role).toBe('primary');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8')).complete).toBe(true);
  });

  it('keeps the partial flag: complete false stays false', async () => {
    write({ complete: false });
    expect((await readResidentialPageStore({ member: 'acme', dir, now: NOW })).complete).toBe(false);
  });

  it('keeps one entry per key when the same request was recorded twice (last wins)', async () => {
    const [first] = entries();
    const again = buildPageStoreEntry({ method: 'POST', url: `${BASE}/jobs`, body: LIST_BODY, status: 200, text: '{"total":2}' });
    write({ entries: [first, again] });
    const store = await readResidentialPageStore({ member: 'acme', dir, now: NOW });
    expect(store.entries.size).toBe(1);
    expect(JSON.parse([...store.entries.values()][0].text).total).toBe(2);
  });

  it('reports store_missing when latest.json does not exist', async () => {
    expect(await outcomeOf()).toBe('store_missing');
  });

  it('reports store_stale past maxAgeMs (default 36h)', async () => {
    write();
    expect(await outcomeOf({ now: Date.parse('2026-12-17T20:00:00Z') })).toBe('store_stale');
    expect(await outcomeOf({ now: Date.parse('2026-12-17T20:00:00Z'), maxAgeMs: 48 * 3600 * 1000 })).toBe('ok');
  });

  it('reports store_corrupt when the gz file no longer matches its sha256', async () => {
    const written = write();
    const file = path.join(dir, written.run, 'store.json.gz');
    const bytes = fs.readFileSync(file);
    bytes[bytes.length - 12] ^= 0xff;
    fs.writeFileSync(file, bytes);
    expect(await outcomeOf()).toBe('store_corrupt');
  });

  it('reports store_corrupt when an entry text was edited and the manifest was redone around it', async () => {
    const written = write();
    const file = path.join(dir, written.run, 'store.json.gz');
    const store = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
    store.entries[0].text = '{"total":999}';
    const rewritten = zlib.gzipSync(Buffer.from(JSON.stringify(store)));
    fs.writeFileSync(file, rewritten);
    rewriteManifest((manifest) => { manifest.storeSha256 = sha256Hex(rewritten); manifest.storeBytes = rewritten.length; });
    expect(await outcomeOf()).toBe('store_corrupt');
  });

  it('reports store_corrupt when an entry key does not match its request', async () => {
    const written = write();
    const file = path.join(dir, written.run, 'store.json.gz');
    const store = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
    store.entries[1].url = `${BASE}/job/Zurich/Other_R9`;
    const rewritten = zlib.gzipSync(Buffer.from(JSON.stringify(store)));
    fs.writeFileSync(file, rewritten);
    rewriteManifest((manifest) => { manifest.storeSha256 = sha256Hex(rewritten); manifest.storeBytes = rewritten.length; });
    expect(await outcomeOf()).toBe('store_corrupt');
  });

  it('reports store_corrupt for the page-snapshot format of alten, a manifest of another member, a future date and a missing gz', async () => {
    fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ schema: 1, run: 'runs/20261216T063000Z/', fetchedAt: FETCHED_AT, pages: 3 }));
    expect(await outcomeOf()).toBe('store_corrupt');

    write();
    expect(await outcomeOf({ member: 'other' })).toBe('store_corrupt');
    const pointerFile = path.join(dir, 'latest.json');
    const pointer = JSON.parse(fs.readFileSync(pointerFile, 'utf8'));
    fs.writeFileSync(pointerFile, JSON.stringify({ ...pointer, fetchedAt: '2026-12-16T12:30:00Z' }));
    expect(await outcomeOf()).toBe('store_corrupt');

    fs.writeFileSync(pointerFile, JSON.stringify(pointer));
    fs.rmSync(path.join(dir, 'runs/20261216T063000Z/store.json.gz'));
    expect(await outcomeOf()).toBe('store_corrupt');
  });

  it('reports store_corrupt when the manifest does not describe the pointer', async () => {
    write();
    rewriteManifest((manifest) => { manifest.complete = false; });
    expect(await outcomeOf()).toBe('store_corrupt');
  });
});

describe('readResidentialPageStore (GCS through the shared source)', () => {
  function gcsFetch(files: Record<string, Buffer>, calls: string[]) {
    return async (input: string | URL, init?: { headers?: Record<string, string> }) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('metadata.google.internal')) return new Response(JSON.stringify({ access_token: 'test-token' }), { status: 200 });
      const name = decodeURIComponent(/\/o\/([^?]+)\?alt=media/.exec(url)?.[1] ?? '');
      expect(init?.headers?.Authorization).toBe('Bearer test-token');
      const file = files[name];
      return file ? new Response(file, { status: 200 }) : new Response('nope', { status: 404 });
    };
  }

  function stagedFiles() {
    const written = write();
    const files: Record<string, Buffer> = { 'residential/acme/latest.json': fs.readFileSync(path.join(dir, 'latest.json')) };
    for (const file of written.runFiles) files[`residential/acme/${written.run}${file}`] = fs.readFileSync(path.join(dir, written.run, file));
    return files;
  }

  it('reads the same store from the bucket with the metadata token', async () => {
    const calls: string[] = [];
    const store = await readResidentialPageStore({ member: 'acme', dir: '', now: NOW, fetchImpl: gcsFetch(stagedFiles(), calls) as typeof fetch });
    expect(store.entries.size).toBe(2);
    expect(store.source).toBe('gs://frontaliere-ticino-crawler/residential/acme/');
    expect(calls.filter((url) => url.includes('metadata.google.internal'))).toHaveLength(1);
  });

  it('maps a missing object to store_missing and a GCS error to store_missing', async () => {
    expect(await outcomeOf({ dir: '', fetchImpl: gcsFetch({}, []) })).toBe('store_missing');
    expect(await outcomeOf({ dir: '', fetchImpl: async () => new Response('boom', { status: 500 }) })).toBe('store_missing');
    expect(await outcomeOf({ dir: '', fetchImpl: async () => { throw new Error('offline'); } })).toBe('store_missing');
  });
});
