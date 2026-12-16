import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RESIDENTIAL_DEFAULT_MAX_AGE_MS,
  RESIDENTIAL_ROLES,
  buildResidentialManifest,
  buildResidentialPointer,
  readResidentialSnapshot,
  residentialOrigin,
} from '../scripts/lib/residential-snapshot.mjs';
import {
  DEFAULT_REFRESH_HOURS,
  FAMILY_HOSTS,
  loadResidentialMembers,
  memberRoles,
  parseResidentialMembers,
  unionSparse,
  validateFamilyHosts,
} from '../scripts/residential/members.mjs';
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

describe('residential host preference per family (--roles)', () => {
  const MEMBERS_CLI = path.join(ROOT, 'scripts/residential/members.mjs');
  const cli = (...args: string[]) => spawnSync(process.execPath, [MEMBERS_CLI, ...args], { encoding: 'utf8', cwd: ROOT });
  const rows = (stdout: string) => stdout.trim().split('\n').map((line) => line.split('\t'));
  const sample = [
    { member: 'alten', family: undefined },
    { member: 'roche', family: 'workday' },
    { member: 'sbb', family: 'http' },
  ];

  it('the committed table is valid and names only the workday family', () => {
    expect(() => validateFamilyHosts()).not.toThrow();
    expect(Object.keys(FAMILY_HOSTS)).toEqual(['workday']);
    expect(FAMILY_HOSTS.workday).toEqual({ primaryHost: 'mac-principale', secondaryFreshHours: 26 });
  });

  it('makes the preferred host primary for the family and every other host secondary with the freshness limit', () => {
    expect(memberRoles(sample, 'mac-principale')).toEqual([
      { member: 'alten', role: null, secondaryFreshHours: null },
      { member: 'roche', role: 'primary', secondaryFreshHours: null },
      { member: 'sbb', role: null, secondaryFreshHours: null },
    ]);
    expect(memberRoles(sample, 'mac-agenti')).toEqual([
      { member: 'alten', role: null, secondaryFreshHours: null },
      { member: 'roche', role: 'secondary', secondaryFreshHours: 26 },
      { member: 'sbb', role: null, secondaryFreshHours: null },
    ]);
  });

  it('leaves families without a preference to the role of the machine (also for odd family names)', () => {
    const rolesFor = memberRoles([{ member: 'x', family: 'constructor' }, { member: 'y', family: '__proto__' }], 'mac-agenti');
    expect(rolesFor.map((row: { role: string | null }) => row.role)).toEqual([null, null]);
  });

  it('rejects an invalid host label and an invalid table', () => {
    for (const bad of ['', 'Mac-Agenti', 'mac_agenti', 'mac.agenti', '-mac', 'mac agenti', 'a'.repeat(42)]) {
      expect(() => memberRoles(sample, bad)).toThrow(/etichetta host/);
    }
    expect(() => memberRoles(sample, undefined as unknown as string)).toThrow(/etichetta host/);
    const table = (pref: object) => ({ workday: pref }) as unknown as typeof FAMILY_HOSTS;
    expect(() => validateFamilyHosts(table({ primaryHost: 'Mac', secondaryFreshHours: 26 }))).toThrow(/primaryHost/);
    for (const hours of [0, -1, 1.5, 169, '26', undefined, Number.NaN]) {
      expect(() => validateFamilyHosts(table({ primaryHost: 'mac-principale', secondaryFreshHours: hours }))).toThrow(/secondaryFreshHours/);
    }
  });

  it('the 26 h limit never anticipates the primary and still catches a primary that skipped a morning', () => {
    // Orari UTC del launcher (07:00/19:00 e 07:45/19:45 ora locale, inverno): il secondary (mac-agenti) gira
    // alle 06:00 e 18:00, il primary (mac-principale) alle 06:45 e 18:45. fetchedAt = inizio del crawl del
    // membro, quindi un ritardo di giro (delta) lo sposta solo in avanti e accorcia l'eta' vista dal secondary.
    const limit = FAMILY_HOSTS.workday.secondaryFreshHours;
    const primaryAt = 6.75;
    const secondaryAt = [6, 18];
    const waveAt = 21;
    const maxAgeH = RESIDENTIAL_DEFAULT_MAX_AGE_MS / 3_600_000;
    // Il primary scarica solo se lo store ha almeno DEFAULT_REFRESH_HOURS: alle 18:45 (12 h) salta, alle 06:45 del giorno dopo (24 h) scarica.
    expect(DEFAULT_REFRESH_HOURS).toBeGreaterThan(18.75 - primaryAt);
    expect(DEFAULT_REFRESH_HOURS).toBeLessThanOrEqual(24);
    // Giorno normale: il secondary vede 23,25 h alle 06:00 (store di ieri) e 11,25 h alle 18:00 (store di oggi).
    const morningAge = 24 + secondaryAt[0] - primaryAt;
    const eveningAge = secondaryAt[1] - primaryAt;
    expect(morningAge).toBe(23.25);
    expect(eveningAge).toBe(11.25);
    expect(morningAge).toBeLessThan(limit);
    expect(eveningAge).toBeLessThan(limit);
    // Il primary salta la mattina: alle 18:00 lo store e' quello di ieri, 35,25 h, oltre il limite...
    const eveningAgeAfterMissedMorning = 24 + secondaryAt[1] - primaryAt;
    expect(eveningAgeAfterMissedMorning).toBe(35.25);
    expect(eveningAgeAfterMissedMorning).toBeGreaterThan(limit);
    // ...e ancora leggibile dalla VM: il tentativo del secondary e' l'ultimo utile prima dell'ondata (a 38 h non lo sarebbe piu').
    expect(eveningAgeAfterMissedMorning).toBeLessThanOrEqual(maxAgeH);
    expect(eveningAgeAfterMissedMorning + (waveAt - secondaryAt[1])).toBeGreaterThan(maxAgeH);
    // Con il default del launcher (8 h) il secondary scaricherebbe alle 06:00, 45 minuti prima del primary.
    expect(morningAge).toBeGreaterThan(8);
  });

  it('prints one tab-separated line per member, in the order of --list, and leaves --list untouched', () => {
    const list = cli('--list');
    expect(list.status).toBe(0);
    const listRows = rows(list.stdout);
    for (const row of listRows) expect(row).toHaveLength(2);
    const principale = cli('--roles', '--host', 'mac-principale');
    const agenti = cli('--roles', '--host', 'mac-agenti');
    expect(principale.status).toBe(0);
    expect(agenti.status).toBe(0);
    const members = loadResidentialMembers() as Array<{ member: string, family?: string }>;
    for (const out of [principale, agenti]) {
      const parsed = rows(out.stdout);
      expect(parsed.map((row) => row[0])).toEqual(listRows.map((row) => row[0]));
      for (const row of parsed) expect(row).toHaveLength(3);
    }
    members.forEach((entry, index) => {
      const workday = entry.family === 'workday';
      expect(rows(principale.stdout)[index].slice(1)).toEqual(workday ? ['primary', '-'] : ['-', '-']);
      expect(rows(agenti.stdout)[index].slice(1)).toEqual(workday ? ['secondary', '26'] : ['-', '-']);
    });
    expect(members.some((entry) => entry.family === 'workday')).toBe(true);
    expect(members.some((entry) => entry.family === 'http')).toBe(true);
    expect(members.some((entry) => entry.family === undefined)).toBe(true);
  });

  it('exits non-zero with a message on stderr for a bad host or missing arguments', () => {
    const badHost = cli('--roles', '--host', 'Mac.Agenti');
    expect(badHost.status).toBe(1);
    expect(badHost.stdout).toBe('');
    expect(badHost.stderr).toMatch(/etichetta host/);
    for (const args of [['--roles'], ['--roles', '--host'], ['--roles', 'mac-agenti'], ['--roles', '--host', 'a', 'b']]) {
      const out = cli(...args);
      expect(out.status).toBe(64);
      expect(out.stderr).toMatch(/uso:/);
    }
    expect(execFileSync(process.execPath, [MEMBERS_CLI, '--list'], { encoding: 'utf8', cwd: ROOT })).toMatch(/^alten\tscripts\/residential\/alten-snapshot\.mjs$/m);
  });
});
