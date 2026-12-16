import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RESIDENTIAL_ROLES,
  buildResidentialManifest,
  buildResidentialPointer,
  readResidentialSnapshot,
  residentialOrigin,
} from '../scripts/lib/residential-snapshot.mjs';
import { loadResidentialMembers, parseResidentialMembers, unionSparse } from '../scripts/residential/members.mjs';
import { writeSnapshotFiles } from '../scripts/residential/alten-snapshot.mjs';
import { fixturePages } from './helpers-alten-residential-fixtures';

const ROOT = path.resolve(import.meta.dirname, '..');
const FETCHED_AT = '2026-12-16T06:30:00Z';
const NOW = Date.parse('2026-12-16T09:30:00Z');

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'residential-members-test-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('residential member registry', () => {
  it('the committed registry is valid and points at fetchers that exist', () => {
    const members = loadResidentialMembers();
    expect(members.map((entry: { member: string }) => entry.member)).toContain('alten');
    for (const entry of members as Array<{ fetcher: string }>) {
      expect(fs.existsSync(path.join(ROOT, entry.fetcher))).toBe(true);
    }
  });

  it('the sparse union never asks for the heavy trees', () => {
    for (const pattern of unionSparse(loadResidentialMembers()) as string[]) {
      expect(pattern.startsWith('/')).toBe(true);
      expect(pattern).not.toMatch(/^\/(public|data\/jobs|packages\/articles\/content)(\/|$)/);
    }
  });

  it('accepts a second member and merges the sparse lists without duplicates', () => {
    const members = parseResidentialMembers([
      { member: 'alpha', fetcher: 'scripts/residential/alpha-snapshot.mjs', sparse: ['/services/', '/data/a.json'] },
      { member: 'beta', fetcher: 'scripts/residential/beta-snapshot.mjs', sparse: ['/services/'] },
    ]);
    expect(unionSparse(members)).toEqual(['/services/', '/data/a.json']);
  });

  it('rejects bad names, duplicates, foreign fetchers, missing fetchers and unsafe or heavy patterns', () => {
    const heavyJobs = `/data/${'jobs'}/`;
    const bad = [
      { member: 'Bad Name', fetcher: 'scripts/residential/x.mjs' },
      { member: 'dup', fetcher: 'scripts/residential/dup.mjs' },
      { member: 'dup', fetcher: 'scripts/residential/dup.mjs' },
      { member: 'outside', fetcher: 'scripts/crawl.mjs' },
      { member: 'traversal', fetcher: 'scripts/residential/../crawl.mjs' },
      { member: 'ghost', fetcher: 'scripts/residential/ghost.mjs' },
      { member: 'heavy', fetcher: 'scripts/residential/heavy.mjs', sparse: ['/public/images/', heavyJobs, '/packages/articles/content/x'] },
      { member: 'unsafe', fetcher: 'scripts/residential/unsafe.mjs', sparse: ['relative/', '/a/../b', '/*', '/'] },
    ];
    let message = '';
    try {
      parseResidentialMembers(bad, { fetcherExists: (file: string) => file !== 'scripts/residential/ghost.mjs' });
    } catch (error) {
      message = (error as Error).message;
    }
    for (const needle of ['nome non valido', 'duplicato "dup"', 'outside: fetcher fuori', 'traversal: fetcher fuori', 'ghost: fetcher', 'heavy: pattern sparse non ammesso "/public/images/"', 'heavy: pattern sparse non ammesso "/packages/articles/content/x"', 'unsafe: pattern sparse non ammesso "relative/"']) {
      expect(message).toContain(needle);
    }
    expect(message.match(/heavy: pattern/g)?.length).toBe(3);
    expect(message.match(/unsafe: pattern/g)?.length).toBe(4);
  });

  it('rejects an empty or non-array registry', () => {
    expect(() => parseResidentialMembers([])).toThrow(/vuoto/);
    expect(() => parseResidentialMembers({ member: 'alten' })).toThrow(/vuoto|array/);
  });
});

describe('residential origin (host and role)', () => {
  it('defaults the host to the short hostname and leaves the role out', () => {
    expect(residentialOrigin({ env: {}, hostname: 'mac-test.local' })).toEqual({ host: 'mac-test' });
  });

  it('takes host and role from the environment', () => {
    expect(residentialOrigin({ env: { RESIDENTIAL_HOST: 'agenti', RESIDENTIAL_ROLE: 'primary' }, hostname: 'x' }))
      .toEqual({ host: 'agenti', role: 'primary' });
    expect(RESIDENTIAL_ROLES).toEqual(['primary', 'secondary']);
  });

  it('falls back to "unknown" for a host with odd characters and refuses an unknown role', () => {
    expect(residentialOrigin({ env: { RESIDENTIAL_HOST: 'bad host;rm' }, hostname: 'x' })).toEqual({ host: 'unknown' });
    expect(() => residentialOrigin({ env: { RESIDENTIAL_ROLE: 'boss' }, hostname: 'x' })).toThrow(/RESIDENTIAL_ROLE/);
  });

  it('writes host and role in manifest.json and latest.json', () => {
    const written = writeSnapshotFiles({ stageDir: dir, fetchedAt: FETCHED_AT, pages: fixturePages(), host: 'agenti', role: 'secondary' });
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, written.run, 'manifest.json'), 'utf8'));
    const pointer = JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8'));
    expect(manifest).toMatchObject({ schema: 1, member: 'alten', fetcher: 'mac-residential', host: 'agenti', role: 'secondary' });
    expect(pointer).toEqual({ schema: 1, run: 'runs/20261216T063000Z/', fetchedAt: FETCHED_AT, pages: 3, host: 'agenti', role: 'secondary' });
  });

  it('keeps the old shape when host and role are not given', () => {
    expect(Object.keys(buildResidentialPointer({ run: 'runs/20261216T063000Z/', fetchedAt: FETCHED_AT, pages: 1 })))
      .toEqual(['schema', 'run', 'fetchedAt', 'pages']);
    expect(buildResidentialManifest({ member: 'alten', fetchedAt: FETCHED_AT, pages: [] })).not.toHaveProperty('host');
    expect(buildResidentialPointer({ run: 'runs/20261216T063000Z/', fetchedAt: FETCHED_AT, pages: 1, role: 'boss' })).not.toHaveProperty('role');
  });

  it('the VM reader accepts a copy with the extra fields and a copy without them', async () => {
    writeSnapshotFiles({ stageDir: dir, fetchedAt: FETCHED_AT, pages: fixturePages(), host: 'agenti', role: 'primary' });
    const withFields = await readResidentialSnapshot({ member: 'alten', dir, now: NOW });
    expect(withFields.pages).toHaveLength(3);
    expect(withFields.manifest).toMatchObject({ host: 'agenti', role: 'primary' });
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    writeSnapshotFiles({ stageDir: dir, fetchedAt: FETCHED_AT, pages: fixturePages() });
    expect((await readResidentialSnapshot({ member: 'alten', dir, now: NOW })).pages).toHaveLength(3);
  });
});
