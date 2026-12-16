import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readResidentialSnapshot, sha256Hex } from '../scripts/lib/residential-snapshot.mjs';
import { writeSnapshotFiles } from '../scripts/residential/alten-snapshot.mjs';
import { CHALLENGE_HTML, fixturePages } from './helpers-alten-residential-fixtures';

const FETCHED_AT = '2026-12-16T06:30:00Z';
const NOW = Date.parse('2026-12-16T09:30:00Z');

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'residential-snapshot-test-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function write(pages = fixturePages(), fetchedAt = FETCHED_AT) {
  return writeSnapshotFiles({ stageDir: dir, fetchedAt, pages });
}

async function outcomeOf(options: Record<string, unknown> = {}) {
  try {
    await readResidentialSnapshot({ member: 'alten', dir, now: NOW, ...options });
    return 'ok';
  } catch (error) {
    return (error as { outcome?: string }).outcome ?? `unexpected:${(error as Error).message}`;
  }
}

describe('readResidentialSnapshot (disk)', () => {
  it('reads a fresh, intact copy and verifies every page', async () => {
    write();
    const snapshot = await readResidentialSnapshot({ member: 'alten', dir, now: NOW });
    expect(snapshot.run).toBe('runs/20261216T063000Z/');
    expect(snapshot.pages.map((page: { file: string }) => page.file)).toEqual(['listing.html', 'detail-1.html', 'detail-2.html']);
    expect(snapshot.ageMs).toBe(3 * 3600 * 1000);
    expect(snapshot.manifest.fetcher).toBe('mac-residential');
  });

  it('reports snapshot_missing when latest.json does not exist', async () => {
    expect(await outcomeOf()).toBe('snapshot_missing');
  });

  it('reports snapshot_stale past maxAgeMs (default 36h)', async () => {
    write();
    expect(await outcomeOf({ now: Date.parse('2026-12-17T20:00:00Z') })).toBe('snapshot_stale');
    expect(await outcomeOf({ now: Date.parse('2026-12-17T20:00:00Z'), maxAgeMs: 48 * 3600 * 1000 })).toBe('ok');
  });

  it('reports snapshot_corrupt when a page no longer matches its sha256', async () => {
    const written = write();
    fs.appendFileSync(path.join(dir, written.run, 'detail-1.html'), '<!-- tampered -->');
    expect(await outcomeOf()).toBe('snapshot_corrupt');
  });

  it('reports snapshot_corrupt when a file of the run is missing', async () => {
    const written = write();
    fs.rmSync(path.join(dir, written.run, 'detail-2.html'));
    expect(await outcomeOf()).toBe('snapshot_corrupt');
  });

  it('reports snapshot_challenge when a page is a Cloudflare challenge (sha256 consistent)', async () => {
    const pages = fixturePages();
    pages[1] = { ...pages[1], title: 'Nur einen Moment…', html: CHALLENGE_HTML };
    write(pages);
    expect(await outcomeOf()).toBe('snapshot_challenge');
  });

  it('reports snapshot_corrupt for a non-200 page that is not a challenge', async () => {
    const pages = fixturePages();
    pages[2] = { ...pages[2], status: 500 };
    write(pages);
    expect(await outcomeOf()).toBe('snapshot_corrupt');
  });

  it('rejects a pointer that tries to leave the runs/ tree', async () => {
    write();
    fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ schema: 1, run: 'runs/../../etc/', fetchedAt: FETCHED_AT, pages: 3 }));
    expect(await outcomeOf()).toBe('snapshot_corrupt');
  });

  it('rejects a manifest that disagrees with the pointer', async () => {
    write();
    const pointerPath = path.join(dir, 'latest.json');
    const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8'));
    fs.writeFileSync(pointerPath, JSON.stringify({ ...pointer, pages: 99 }));
    expect(await outcomeOf()).toBe('snapshot_corrupt');
  });

  it('rejects a fetchedAt in the future', async () => {
    write(fixturePages(), '2026-12-16T12:30:00Z');
    expect(await outcomeOf()).toBe('snapshot_corrupt');
  });

  it('honours JOBS_RESIDENTIAL_SNAPSHOT_DIR', async () => {
    write();
    process.env.JOBS_RESIDENTIAL_SNAPSHOT_DIR = dir;
    try {
      const snapshot = await readResidentialSnapshot({ member: 'alten', now: NOW });
      expect(snapshot.pages).toHaveLength(3);
    } finally {
      delete process.env.JOBS_RESIDENTIAL_SNAPSHOT_DIR;
    }
  });
});

describe('readResidentialSnapshot (GCS with a fake fetch)', () => {
  function fakeGcs(objects: Map<string, Buffer>, calls: string[] = []) {
    return (async (input: string, init?: { headers?: Record<string, string> }) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('http://metadata.google.internal/')) {
        expect(init?.headers?.['Metadata-Flavor']).toBe('Google');
        return new Response(JSON.stringify({ access_token: 'fake-token', expires_in: 3000 }), { status: 200 });
      }
      expect(init?.headers?.Authorization).toBe('Bearer fake-token');
      const match = /\/o\/([^?]+)\?alt=media$/.exec(url);
      const name = match ? decodeURIComponent(match[1]) : '';
      const body = objects.get(name);
      if (!body) return new Response('not found', { status: 404 });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
  }

  function objectsFromDisk(): Map<string, Buffer> {
    const objects = new Map<string, Buffer>();
    const walk = (current: string) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else objects.set(`residential/alten/${path.relative(dir, full)}`, fs.readFileSync(full));
      }
    };
    walk(dir);
    return objects;
  }

  it('reads latest.json, the manifest and the pages from the bucket', async () => {
    write();
    const calls: string[] = [];
    const snapshot = await readResidentialSnapshot({
      member: 'alten', bucket: 'test-bucket', now: NOW, dir: '', fetchImpl: fakeGcs(objectsFromDisk(), calls),
    });
    expect(snapshot.pages).toHaveLength(3);
    expect(snapshot.source).toBe('gs://test-bucket/residential/alten/');
    expect(calls[0]).toContain('metadata.google.internal');
    expect(calls.some((url) => url.includes('/b/test-bucket/o/residential%2Falten%2Flatest.json?alt=media'))).toBe(true);
    // un solo token per lettura
    expect(calls.filter((url) => url.includes('metadata.google.internal'))).toHaveLength(1);
  });

  it('reports snapshot_missing on a 404 for latest.json', async () => {
    let outcome = '';
    try {
      await readResidentialSnapshot({ member: 'alten', bucket: 'b', now: NOW, dir: '', fetchImpl: fakeGcs(new Map()) });
    } catch (error) { outcome = (error as { outcome: string }).outcome; }
    expect(outcome).toBe('snapshot_missing');
  });

  it('reports snapshot_missing when the metadata server is unreachable (not on GCP)', async () => {
    let outcome = '';
    const failing = (async () => { throw new Error('getaddrinfo ENOTFOUND metadata.google.internal'); }) as unknown as typeof fetch;
    try {
      await readResidentialSnapshot({ member: 'alten', bucket: 'b', now: NOW, dir: '', fetchImpl: failing });
    } catch (error) { outcome = (error as { outcome: string }).outcome; }
    expect(outcome).toBe('snapshot_missing');
  });

  it('detects a sha256 mismatch on an object read from the bucket', async () => {
    const written = write();
    const objects = objectsFromDisk();
    const key = `residential/alten/${written.run}listing.html`;
    objects.set(key, Buffer.from('<html><title>x</title></html>'));
    let outcome = '';
    try {
      await readResidentialSnapshot({ member: 'alten', bucket: 'b', now: NOW, dir: '', fetchImpl: fakeGcs(objects) });
    } catch (error) { outcome = (error as { outcome: string }).outcome; }
    expect(outcome).toBe('snapshot_corrupt');
    expect(sha256Hex(objects.get(key)!)).not.toBe(JSON.parse(objects.get(`residential/alten/${written.run}manifest.json`)!.toString()).pages[0].sha256);
  });
});
