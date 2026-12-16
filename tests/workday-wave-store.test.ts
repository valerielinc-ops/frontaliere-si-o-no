import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DUE_SLACK_HOURS,
  healthKeyOf,
  main,
  planGroup,
} from '../scripts/ci/crawler-wave-plan.mjs';
import { loadGroupPlan } from '../scripts/ci/crawler-group-launcher.mjs';
import { writePageStoreFiles, buildPageStoreEntry } from '../scripts/lib/residential-page-store.mjs';
import { decideWaveDue, nextWaveTime, resolveStoreFreshKeys } from '../scripts/lib/workday-wave-store.mjs';

const NOW = new Date('2026-12-16T21:00:00Z');
const hoursAgo = (hours: number, from = NOW) => new Date(from.getTime() - hours * 3_600_000).toISOString();

// Gruppo di prova: membri veri del roster, salute inventata.
const PLAN = loadGroupPlan('02');
const [A, B, C] = PLAN.members;
const KEY_A = healthKeyOf(A);
const KEY_B = healthKeyOf(B);
const KEY_C = healthKeyOf(C);
const ALL_KEYS = PLAN.members.map(healthKeyOf);
const TIERS = { tiers: Object.fromEntries(ALL_KEYS.map((key) => [key, 1])), overrides: {} };

function healthOf(overrides: Record<string, object>, defaultAgeHours = 30) {
  return {
    crawlers: Object.fromEntries(ALL_KEYS.map((key) => [key, {
      _lastObservedJobs: 1,
      _lastObservedFreshnessAt: hoursAgo(defaultAgeHours),
      status: 'healthy',
      ...(overrides[key] ?? {}),
    }])),
  };
}

const broken = (emptyRuns: number, extra: object = {}) => ({ status: 'broken', consecutiveEmptyRuns: emptyRuns, ...extra });

describe('piano delle ondate con uno store residenziale', () => {
  it('senza storeFresh il risultato e\' quello di sempre: stesse chiavi, nessun campo nuovo', () => {
    const result = planGroup({ group: '02', plan: PLAN, health: healthOf({ [KEY_A]: broken(11) }), tiersDoc: TIERS, now: NOW });
    expect(Object.keys(result).sort()).toEqual(['due', 'forced', 'group', 'quarantine', 'skipped']);
    expect(result.skipped.find((item: { slug: string }) => item.slug === A.slug)?.reason).toBe('backoff');
  });

  it('un membro in backoff per 429 con uno store fresco e\' dovuto secondo la sola fascia', () => {
    // 30 h di eta' in fascia da 24 h: dovuto senza backoff; con 11 esecuzioni vuote il backoff (x4) lo salterebbe
    const health = healthOf({ [KEY_A]: broken(11) });
    const without = planGroup({ group: '02', plan: PLAN, health, tiersDoc: TIERS, now: NOW });
    expect(without.due).not.toContain(A.slug);
    const withStore = planGroup({ group: '02', plan: PLAN, health, tiersDoc: TIERS, now: NOW, storeFresh: new Set([KEY_A]) });
    expect(withStore.due).toContain(A.slug);
    expect(withStore.byStore).toEqual([A.slug]);
  });

  it('un membro in cooldown 429 con ripresa futura e\' dovuto se ha lo store, non altrimenti', () => {
    const cooldown = { status: 'rate-limited-cooldown', _lastObservedRateLimit: { nextAttemptAfter: hoursAgo(-5) } };
    const health = healthOf({ [KEY_A]: cooldown, [KEY_B]: cooldown });
    const result = planGroup({ group: '02', plan: PLAN, health, tiersDoc: TIERS, now: NOW, storeFresh: new Set([KEY_A]) });
    expect(result.due).toContain(A.slug);
    expect(result.due).not.toContain(B.slug);
    expect(result.skipped.find((item: { slug: string }) => item.slug === B.slug)?.reason).toBe('cooldown');
  });

  it('lo store non rende dovuto cio\' che la fascia non rende dovuto', () => {
    const health = healthOf({ [KEY_A]: { ...broken(11), _lastObservedFreshnessAt: hoursAgo(24 - DUE_SLACK_HOURS - 1) } });
    const result = planGroup({ group: '02', plan: PLAN, health, tiersDoc: TIERS, now: NOW, storeFresh: new Set([KEY_A]) });
    expect(result.due).not.toContain(A.slug);
    expect(result.skipped.find((item: { slug: string }) => item.slug === A.slug)?.reason).toBe('not-due');
  });

  it('i membri senza store non cambiano: il criterio e\' lo store, non il nome; un predicato vale come un Set', () => {
    const health = healthOf({ [KEY_A]: broken(11), [KEY_B]: broken(11) });
    const result = planGroup({ group: '02', plan: PLAN, health, tiersDoc: TIERS, now: NOW, storeFresh: (key: string) => key === KEY_B });
    expect(result.due).toContain(B.slug);
    expect(result.due).not.toContain(A.slug);
    expect(result.byStore).toEqual([B.slug]);
  });

  it('la riga di CLI `--json` porta byStore solo quando c\'e\' una deroga', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-plan-test-'));
    try {
      const healthPath = path.join(dir, 'health.json');
      const tiersPath = path.join(dir, 'tiers.json');
      fs.writeFileSync(healthPath, JSON.stringify(healthOf({ [KEY_A]: broken(11) })));
      fs.writeFileSync(tiersPath, JSON.stringify(TIERS));
      let text = '';
      main(['--group', '02', '--now', NOW.toISOString(), '--json'], { healthPath, tiersPath, out: (t: string) => { text += t; }, storeFresh: new Set([KEY_A]) });
      expect(JSON.parse(text).due).toContain(A.slug);
      expect(JSON.parse(text).byStore).toEqual([A.slug]);
      text = '';
      main(['--group', '02', '--now', NOW.toISOString(), '--json'], { healthPath, tiersPath, out: (t: string) => { text += t; } });
      expect(JSON.parse(text).due).not.toContain(A.slug);
      expect(JSON.parse(text)).not.toHaveProperty('byStore');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('prossima ondata', () => {
  it('21:00Z dello stesso giorno se non e\' ancora passata, altrimenti il giorno dopo', () => {
    expect(nextWaveTime(new Date('2026-12-16T07:00:00Z')).toISOString()).toBe('2026-12-16T21:00:00.000Z');
    expect(nextWaveTime(new Date('2026-12-16T19:45:00Z')).toISOString()).toBe('2026-12-16T21:00:00.000Z');
    expect(nextWaveTime(new Date('2026-12-16T21:00:00Z')).toISOString()).toBe('2026-12-17T21:00:00.000Z');
    expect(nextWaveTime(new Date('2026-12-31T22:30:00Z')).toISOString()).toBe('2027-01-01T21:00:00.000Z');
    expect(nextWaveTime(new Date('2026-12-16T07:00:00Z'), 5).toISOString()).toBe('2026-12-17T05:00:00.000Z');
    expect(nextWaveTime(new Date('2026-12-16T07:00:00Z'), 99).toISOString()).toBe('2026-12-16T21:00:00.000Z');
  });
});

describe('store fresco letto dal piano', () => {
  let dir: string;
  const registry = (...keys: string[]) => () => keys.map((member) => ({ member, family: 'workday' }));
  const quiet = () => {};

  function writeStore(member: string, { complete, fetchedAt }: { complete: boolean; fetchedAt: string }) {
    const stage = path.join(dir, member);
    writePageStoreFiles({
      stageDir: stage, member, family: 'workday', fetchedAt, complete, requests: 1,
      entries: [buildPageStoreEntry({ method: 'GET', url: 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/job/x', status: 200, text: '{"a":1}' })],
      host: 'test', role: 'primary',
    });
    return stage;
  }

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-store-test-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  // Ogni membro ha la sua cartella sotto `dir`: il lettore da' `dir` alla sorgente disco di UN membro.
  const readPointerFrom = (base: string) => async (options: { member: string; now: number; maxAgeMs: number }) => {
    const { readResidentialPointer } = await import('../scripts/lib/residential-page-store.mjs');
    return readResidentialPointer({ ...options, dir: path.join(base, options.member) });
  };

  it('conta solo uno store COMPLETO e FRESCO di un membro registrato', async () => {
    writeStore('uno', { complete: true, fetchedAt: hoursAgo(10) });
    writeStore('parziale', { complete: false, fetchedAt: hoursAgo(10) });
    writeStore('vecchio', { complete: true, fetchedAt: hoursAgo(40) });
    writeStore('fuori-registro', { complete: true, fetchedAt: hoursAgo(1) });
    const fresh = await resolveStoreFreshKeys({
      keys: ['uno', 'parziale', 'vecchio', 'mancante', 'fuori-registro'],
      now: NOW, env: {}, log: quiet, readPointer: readPointerFrom(dir),
      loadMembers: registry('uno', 'parziale', 'vecchio', 'mancante'),
    });
    expect([...fresh]).toEqual(['uno']);
  });

  it('e\' fail-open: registro illeggibile o sorgente che esplode lasciano il piano di sempre', async () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    const unreadable = await resolveStoreFreshKeys({ keys: ['uno'], now: NOW, env: {}, log, loadMembers: () => { throw new Error('registro rotto'); } });
    expect(unreadable.size).toBe(0);
    const exploding = await resolveStoreFreshKeys({
      keys: ['uno'], now: NOW, env: {}, log, loadMembers: registry('uno'),
      readPointer: async () => { throw new Error('GCS giu'); },
    });
    expect(exploding.size).toBe(0);
    expect(lines.join('\n')).toContain('registro rotto');
    expect(lines.join('\n')).toContain('GCS giu');
  });

  it('CRAWLER_WAVE_RESIDENTIAL_STORE=0 e JOBS_RESIDENTIAL_PAGE_STORE=0 non leggono nulla', async () => {
    writeStore('uno', { complete: true, fetchedAt: hoursAgo(1) });
    let reads = 0;
    const readPointer = async () => { reads += 1; throw new Error('non deve leggere'); };
    for (const env of [{ CRAWLER_WAVE_RESIDENTIAL_STORE: '0' }, { JOBS_RESIDENTIAL_PAGE_STORE: '0' }]) {
      const fresh = await resolveStoreFreshKeys({ keys: ['uno'], now: NOW, env, log: quiet, readPointer, loadMembers: registry('uno') });
      expect(fresh.size).toBe(0);
    }
    expect(reads).toBe(0);
  });

  it('un puntatore letto dal disco con JOBS_RESIDENTIAL_SNAPSHOT_DIR vale come su GCS', async () => {
    const stage = writeStore('uno', { complete: true, fetchedAt: hoursAgo(2) });
    const fresh = await resolveStoreFreshKeys({
      keys: ['uno'], now: NOW, log: quiet, loadMembers: registry('uno'),
      env: { JOBS_RESIDENTIAL_SNAPSHOT_DIR: stage },
    });
    expect([...fresh]).toEqual(['uno']);
  });
});

describe('membro dovuto alla prossima ondata (lato Mac)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-due-test-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const members = () => ALL_KEYS.map((member) => ({ member, family: 'workday' }));

  function setup(health: object) {
    const healthPath = path.join(dir, 'health.json');
    const tiersPath = path.join(dir, 'tiers.json');
    fs.writeFileSync(healthPath, JSON.stringify(health));
    fs.writeFileSync(tiersPath, JSON.stringify(TIERS));
    return { healthPath, tiersPath, repoRoot: fileURLToPath(new URL('..', import.meta.url)) };
  }

  it('calcola all\'ora della prossima ondata e ignora backoff e cooldown: conta solo la fascia', async () => {
    // alle 07:00Z l'ondata e' alle 21:00Z: A ha 30 h di eta' alle 21:00 -> dovuto; B no (ne ha 10)
    const now = new Date('2026-12-16T07:00:00Z');
    const health = healthOf({
      [KEY_A]: { ...broken(11), _lastObservedFreshnessAt: hoursAgo(30, NOW) },
      [KEY_B]: { ...broken(11), _lastObservedFreshnessAt: hoursAgo(10, NOW) },
      [KEY_C]: { _lastObservedFreshnessAt: hoursAgo(30, NOW) },
    });
    const paths = setup(health);
    const a = await decideWaveDue({ member: KEY_A, now, env: {}, loadMembers: members, ...paths });
    expect(a.due).toBe(true);
    expect(a.wave).toBe('2026-12-16T21:00:00.000Z');
    expect(a.group).toBe('02');
    const b = await decideWaveDue({ member: KEY_B, now, env: {}, loadMembers: members, ...paths });
    expect(b.due).toBe(false);
    expect(b.reason).toContain('non dovuto alla prossima ondata');
    expect(b.reason).toContain('2026-12-16T21:00:00.000Z');
  });

  it('un membro che nessun gruppo lancia non e\' dovuto', async () => {
    const paths = setup(healthOf({}));
    const result = await decideWaveDue({ member: 'membro-che-non-esiste', now: new Date('2026-12-16T07:00:00Z'), env: {}, loadMembers: members, ...paths });
    expect(result.due).toBe(false);
    expect(result.computed).toBe(true);
    expect(result.reason).toContain('nessun gruppo');
  });

  it('se il piano non si calcola il membro e\' dovuto per prudenza', async () => {
    const result = await decideWaveDue({
      member: KEY_A, now: new Date('2026-12-16T07:00:00Z'), env: {}, loadMembers: members,
      healthPath: path.join(dir, 'non-esiste.json'), repoRoot: fileURLToPath(new URL('..', import.meta.url)),
    });
    expect(result.due).toBe(true);
    expect(result.computed).toBe(false);
    expect(result.reason).toContain('non calcolabile');
  });

  it('RESIDENTIAL_WAVE_HOUR_UTC sposta l\'ora dell\'ondata', async () => {
    const paths = setup(healthOf({}));
    const result = await decideWaveDue({ member: KEY_A, now: new Date('2026-12-16T07:00:00Z'), env: { RESIDENTIAL_WAVE_HOUR_UTC: '5' }, loadMembers: members, ...paths });
    expect(result.wave).toBe('2026-12-17T05:00:00.000Z');
  });
});
