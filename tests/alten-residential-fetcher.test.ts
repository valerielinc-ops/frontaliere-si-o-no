import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAltenSwissLocation, parseAltenListingHtml } from '../scripts/lib/alten-job-parser.mjs';
import { readResidentialSnapshot } from '../scripts/lib/residential-snapshot.mjs';
import {
  IncompleteSnapshotError,
  MAX_PAGE_REQUESTS,
  MIN_REQUEST_INTERVAL_MS,
  isTrustedAltenUrl,
  planUploads,
  selectDetailUrls,
  writeSnapshotFiles,
} from '../scripts/residential/alten-snapshot.mjs';
import { FIXTURE_ROWS, fixturePages, listingHtml } from './helpers-alten-residential-fixtures';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alten-fetcher-test-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('alten residential fetcher', () => {
  it('keeps the pace under 1 request/s with a per-run cap', () => {
    expect(MIN_REQUEST_INTERVAL_MS).toBeGreaterThanOrEqual(1000);
    expect(MAX_PAGE_REQUESTS).toBeLessThanOrEqual(40);
  });

  it('selects the detail URLs of the Swiss rows only', () => {
    const rows = parseAltenListingHtml(listingHtml(FIXTURE_ROWS));
    expect(selectDetailUrls(rows, isAltenSwissLocation)).toEqual([
      'https://www.alten.ch/jobs/901-fixture-901/',
      'https://www.alten.ch/jobs/902-fixture-902/',
    ]);
  });

  it('refuses an empty listing', () => {
    const rows = parseAltenListingHtml('<html><body></body></html>');
    expect(() => selectDetailUrls(rows, isAltenSwissLocation)).toThrow(IncompleteSnapshotError);
  });

  it('refuses a listing at the 100-row cap (termination not proven)', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ id: 1000 + i, title: `Fixture ${i}`, location: 'Ticino' }));
    const rows = parseAltenListingHtml(listingHtml(many));
    expect(() => selectDetailUrls(rows, isAltenSwissLocation)).toThrow(IncompleteSnapshotError);
  });

  it('refuses a detail URL outside alten.ch', () => {
    const rows = parseAltenListingHtml(listingHtml(FIXTURE_ROWS).replace('https://www.alten.ch/jobs/901-', 'https://evil.example/jobs/901-'));
    expect(() => selectDetailUrls(rows, isAltenSwissLocation)).toThrow(IncompleteSnapshotError);
    expect(isTrustedAltenUrl('https://www.alten.ch/jobs/1/')).toBe(true);
    expect(isTrustedAltenUrl('http://www.alten.ch/jobs/1/')).toBe(false);
    expect(isTrustedAltenUrl('/jobs/1/')).toBe(false);
  });

  it('writes a schema-1 manifest and a pointer that the reader accepts', async () => {
    const written = writeSnapshotFiles({ stageDir: dir, fetchedAt: '2026-12-16T06:30:00Z', pages: fixturePages() });
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, written.run, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ schema: 1, member: 'alten', fetcher: 'mac-residential', fetchedAt: '2026-12-16T06:30:00Z' });
    expect(manifest.pages[0]).toMatchObject({ kind: 'listing', file: 'listing.html', status: 200 });
    expect(Object.keys(manifest.pages[0]).sort()).toEqual(['bytes', 'file', 'kind', 'sha256', 'status', 'title', 'url']);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8'))).toEqual({
      schema: 1, run: 'runs/20261216T063000Z/', fetchedAt: '2026-12-16T06:30:00Z', pages: 3,
    });
    const snapshot = await readResidentialSnapshot({ member: 'alten', dir, now: Date.parse('2026-12-16T07:00:00Z') });
    expect(snapshot.pages).toHaveLength(3);
  });

  it('plans the upload with the run files first and latest.json last', () => {
    const written = writeSnapshotFiles({ stageDir: dir, fetchedAt: '2026-12-16T06:30:00Z', pages: fixturePages() });
    const steps = planUploads({ stageDir: dir, run: written.run, runFiles: written.runFiles, bucket: 'test-bucket' });
    expect(steps).toHaveLength(2);
    expect(steps[0].args.at(-1)).toBe('gs://test-bucket/residential/alten/runs/20261216T063000Z/');
    expect(steps[0].args.some((arg: string) => arg.endsWith('manifest.json'))).toBe(true);
    expect(steps[1].args.at(-1)).toBe('gs://test-bucket/residential/alten/latest.json');
    expect(steps[1].args.some((arg: string) => arg.endsWith('latest.json'))).toBe(true);
  });
});
