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
import { DEFAULT_CONFIG } from '../infra/crawler-runner/vm/run-wave.mjs';
import { baseWaveIntervalHours } from '../scripts/lib/crawler-wave-schedule.mjs';
import { decideWaveDue, loadWaveSchedule, nextWaveTime, resolveStoreFreshKeys } from '../scripts/lib/workday-wave-store.mjs';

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
    // 30 h di eta' in fascia da 12 h: dovuto senza backoff; con 11 esecuzioni vuote il backoff (x4) lo salterebbe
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
    const health = healthOf({ [KEY_A]: { ...broken(11), _lastObservedFreshnessAt: hoursAgo(12 - DUE_SLACK_HOURS - 1) } });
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

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCHEDULE = loadWaveSchedule({ root: REPO_ROOT });

describe('prossima ondata (fonte unica: infra/crawler-runner/vm/schedule.json)', () => {
  it('sceglie il primo avvio strettamente futuro anche al cambio d’anno', () => {
    expect(SCHEDULE.startHoursUtc).toEqual([9, 21]);
    expect(nextWaveTime(new Date('2026-12-16T07:00:00Z'), SCHEDULE).toISOString()).toBe('2026-12-16T09:00:00.000Z');
    expect(nextWaveTime(new Date('2026-12-16T09:00:00Z'), SCHEDULE).toISOString()).toBe('2026-12-16T21:00:00.000Z');
    expect(nextWaveTime(new Date('2026-12-16T21:00:00Z'), SCHEDULE).toISOString()).toBe('2026-12-17T09:00:00.000Z');
    expect(nextWaveTime(new Date('2026-12-31T22:30:00Z'), SCHEDULE).toISOString()).toBe('2027-01-01T09:00:00.000Z');
  });

  it('segue il file: un altro orario con minuti sposta la prossima ondata, una forma non gestita lancia', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-schedule-test-'));
    try {
      const file = path.join(dir, 'schedule.json');
      fs.writeFileSync(file, JSON.stringify({ timeZone: 'UTC', start: '30 5 * * *', retry: '0 1 * * *' }));
      const custom = loadWaveSchedule({ file });
      expect(baseWaveIntervalHours(custom)).toBe(24);
      expect(nextWaveTime(new Date('2026-12-16T07:00:00Z'), custom).toISOString()).toBe('2026-12-17T05:30:00.000Z');
      fs.writeFileSync(file, JSON.stringify({ timeZone: 'UTC', start: '0 5,13,21 * * *', retry: '0 1 * * *' }));
      expect(baseWaveIntervalHours(loadWaveSchedule({ file }))).toBe(8);
      for (const start of ['0 21 * * 1', '*/5 * * * *', '0 25 * * *', '0 9,25 * * *', '0 9,09 * * *', '0 21']) {
        fs.writeFileSync(file, JSON.stringify({ timeZone: 'UTC', start, retry: '0 1 * * *' }));
        expect(() => loadWaveSchedule({ file })).toThrow();
      }
      fs.writeFileSync(file, JSON.stringify({ timeZone: 'Europe/Zurich', start: '0 21 * * *', retry: '0 1 * * *' }));
      expect(() => loadWaveSchedule({ file })).toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('provision.sh legge il file e nessun orario resta scritto a mano; la finestra della VM contiene l\'avvio', () => {
    const provision = fs.readFileSync(path.join(REPO_ROOT, 'infra/crawler-runner/vm/provision.sh'), 'utf8');
    expect(provision).toContain('schedule.json');
    expect(provision).toContain('jq -er .start');
    expect(provision).toContain('jq -er .retry');
    expect(provision).toContain('jq -er .timeZone');
    expect(provision).not.toMatch(/0 21 \* \* \*/);
    expect(provision).not.toMatch(/0 1 \* \* \*/);
    expect(provision).not.toContain('--time-zone=UTC');
    const schedule = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'infra/crawler-runner/vm/schedule.json'), 'utf8'));
    expect(schedule).toEqual({ timeZone: 'UTC', start: '0 9,21 * * *', retry: '0 1,13 * * *' });
    // run-wave.mjs (gira dal bucket vm/, non dall'immagine) tiene la sua finestra a mano: deve contenere l'avvio
    const windows = DEFAULT_CONFIG.newWaveWindowsUtc;
    for (const hour of SCHEDULE.startHoursUtc) {
      expect(windows.some(({ startHour, endHour }) => hour >= startHour && hour <= endHour)).toBe(true);
    }
    for (const hour of [1, 13]) {
      expect(windows.some(({ startHour, endHour }) => hour >= startHour && hour <= endHour)).toBe(false);
    }
  });

  it('provision.sh migra la VM solo se il tipo va aggiornato e lo stato è TERMINATED', () => {
    const provision = fs.readFileSync(path.join(REPO_ROOT, 'infra/crawler-runner/vm/provision.sh'), 'utf8');
    expect(provision).toMatch(/if \[\[ "\$machine_type" != "\$MACHINE" \]\]; then[\s\S]*?if \[\[ "\$status" != TERMINATED \]\]; then[\s\S]*?exit 1\s+fi\s+gcloud compute instances set-machine-type .*--machine-type="\$MACHINE"/);
    expect(provision).not.toMatch(/gcloud compute instances stop\b/);
  });

  it('provision.sh sceglie la macchina dalla zona e ripunta gli Scheduler esistenti senza toccarne la pausa', () => {
    const provision = fs.readFileSync(path.join(REPO_ROOT, 'infra/crawler-runner/vm/provision.sh'), 'utf8');
    expect(provision).toContain('Z="${CRAWLER_VM_ZONE:-europe-west8-c}"');
    expect(provision).toMatch(/europe-west6-\*\) MACHINE=e2-highmem-8/);
    expect(provision).toMatch(/\*\) MACHINE=c3-highmem-8/);
    expect(provision).toMatch(/gcloud scheduler jobs update http "\$name" [^\n]*--uri="\$START_URI"/);
    expect(provision).not.toMatch(/gcloud scheduler jobs resume "\$name"/);
  });

  it('il registro porta schedule.json nello sparse della famiglia', async () => {
    const { FAMILY_SPARSE } = await import('../scripts/residential/members.mjs');
    expect(FAMILY_SPARSE.workday).toContain('/infra/crawler-runner/vm/schedule.json');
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

  it('l\'eta\' di 36 h esatte e\' ancora valida (estremo incluso), 36 h e 1 ms no', async () => {
    writeStore('esatto', { complete: true, fetchedAt: hoursAgo(36) });
    writeStore('oltre', { complete: true, fetchedAt: new Date(NOW.getTime() - 36 * 3_600_000 - 1000).toISOString() });
    const fresh = await resolveStoreFreshKeys({
      keys: ['esatto', 'oltre'], now: NOW, env: {}, log: quiet, readPointer: readPointerFrom(dir), loadMembers: registry('esatto', 'oltre'),
    });
    expect([...fresh]).toEqual(['esatto']);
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

describe('tutti i Workday giornalieri', () => {
  it('i 40 membri Workday del registro sono dovuti ogni giorno alle 21:00Z (gruppo chiuso alle 22:00Z, 4 h o 8 h dopo l\'avvio, anche in backoff 429 con lo store)', async () => {
    const { loadResidentialMembers } = await import('../scripts/residential/members.mjs');
    const workday = (loadResidentialMembers() as Array<{ member: string; family?: string }>).filter((entry) => entry.family === 'workday').map((entry) => entry.member);
    expect(workday).toHaveLength(40);
    const { GROUP_IDS } = await import('../scripts/ci/crawler-group-launcher.mjs');
    const wave = new Date('2026-12-18T21:00:00Z');
    const tiers = JSON.parse(fs.readFileSync(new URL('../scripts/ci/crawler-wave-tiers.json', import.meta.url), 'utf8'));
    const plans = GROUP_IDS.map((group: string) => ({ group, plan: loadGroupPlan(group) }));
    for (const closedAt of ['2026-12-17T22:00:00Z', '2026-12-18T05:00:00Z']) {
      const found = new Set<string>();
      const due = new Set<string>();
      for (const { group, plan } of plans) {
        const health = { crawlers: Object.fromEntries(plan.members.map((member: { slug: string }) => [healthKeyOf(member), { _lastObservedJobs: 1, _lastObservedFreshnessAt: closedAt, status: 'broken', consecutiveEmptyRuns: 11 }])) };
        const result = planGroup({ group, plan, health, tiersDoc: tiers, now: wave, storeFresh: (key: string) => workday.includes(key) });
        for (const member of plan.members) if (workday.includes(healthKeyOf(member))) found.add(healthKeyOf(member));
        for (const slug of result.due) {
          const member = plan.members.find((candidate: { slug: string }) => candidate.slug === slug);
          if (member && workday.includes(healthKeyOf(member))) due.add(healthKeyOf(member));
        }
      }
      expect([...found].sort(), closedAt).toEqual([...workday].sort());
      expect([...due].sort(), closedAt).toEqual([...workday].sort());
    }
  }, 120_000);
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
    // alle 07:00Z l'ondata e' alle 09:00Z: A ha 7 h di eta' alle 09:00 -> dovuto; B no (ne ha 3)
    const now = new Date('2026-12-16T07:00:00Z');
    const wave = new Date('2026-12-16T09:00:00Z');
    const health = healthOf({
      [KEY_A]: { ...broken(11), _lastObservedFreshnessAt: hoursAgo(7, wave) },
      [KEY_B]: { ...broken(11), _lastObservedFreshnessAt: hoursAgo(3, wave) },
      [KEY_C]: { _lastObservedFreshnessAt: hoursAgo(7, wave) },
    });
    const paths = setup(health);
    const a = await decideWaveDue({ member: KEY_A, now, env: {}, loadMembers: members, ...paths });
    expect(a.due).toBe(true);
    expect(a.wave).toBe('2026-12-16T09:00:00.000Z');
    expect(a.group).toBe('02');
    const b = await decideWaveDue({ member: KEY_B, now, env: {}, loadMembers: members, ...paths });
    expect(b.due).toBe(false);
    expect(b.reason).toContain('non dovuto alla prossima ondata');
    expect(b.reason).toContain('2026-12-16T09:00:00.000Z');
  });

  it('accettazione: alle 19:30Z con ondata da schedule.json alle 21:00Z un membro che diventa dovuto alle 20:30Z e\' incluso', async () => {
    const now = new Date('2026-12-16T19:30:00Z');
    // fascia da 12 h con slack 8 h: freschezza delle 16:30Z, soglia di 4 h alle 20:30Z
    const health = healthOf({ [KEY_A]: { ...broken(11), _lastObservedFreshnessAt: '2026-12-16T16:30:00.000Z' } });
    const paths = setup(health);
    const result = await decideWaveDue({ member: KEY_A, now, loadMembers: members, ...paths });
    expect(result.wave).toBe('2026-12-16T21:00:00.000Z');
    expect(result.due).toBe(true);
    // con un'ondata anticipata alle 20:00Z (il difetto della variabile d'ambiente) lo stesso membro sarebbe stato saltato
    const early = await decideWaveDue({ member: KEY_A, now, waveAt: '2026-12-16T20:00:00Z', loadMembers: members, ...paths });
    expect(early.due).toBe(false);
  });

  it('un orario dell\'ondata illeggibile rende il membro dovuto per prudenza', async () => {
    const paths = setup(healthOf({}));
    const result = await decideWaveDue({ member: KEY_A, now: new Date('2026-12-16T07:00:00Z'), schedulePath: path.join(dir, 'non-esiste.json'), loadMembers: members, ...paths });
    expect(result.due).toBe(true);
    expect(result.computed).toBe(false);
    expect(result.reason).toContain('orario dell\'ondata non leggibile');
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
});

describe('store fresco per i membri della famiglia http', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-store-http-test-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  function writeHttpStore(member: string, { complete, fetchedAt }: { complete: boolean; fetchedAt: string }) {
    writePageStoreFiles({
      stageDir: path.join(dir, member), member, family: 'http', fetchedAt, complete, requests: 1,
      entries: [buildPageStoreEntry({ method: 'GET', url: 'https://jobs.acme-example.ch/stellen/', status: 200, text: 'x', contentType: 'text/html' })],
      host: 'test', role: 'primary',
    });
  }
  const readPointerFrom = (base: string) => async (options: { member: string; now: number; maxAgeMs: number }) => {
    const { readResidentialPointer } = await import('../scripts/lib/residential-page-store.mjs');
    return readResidentialPointer({ ...options, dir: path.join(base, options.member) });
  };

  it('un membro http con store completo e fresco conta; uno di una famiglia senza gate no', async () => {
    writeHttpStore('sito-http', { complete: true, fetchedAt: hoursAgo(5) });
    writeHttpStore('sito-parziale', { complete: false, fetchedAt: hoursAgo(5) });
    writeHttpStore('sito-altro', { complete: true, fetchedAt: hoursAgo(5) });
    const fresh = await resolveStoreFreshKeys({
      keys: ['sito-http', 'sito-parziale', 'sito-altro'], now: NOW, env: {}, log: () => {}, readPointer: readPointerFrom(dir),
      loadMembers: () => [
        { member: 'sito-http', family: 'http' }, { member: 'sito-parziale', family: 'http' }, { member: 'sito-altro', family: 'altra-famiglia' },
      ],
    });
    expect([...fresh]).toEqual(['sito-http']);
  });

  it('i membri http del registro stanno nei gruppi 10, 11, 12, 15, 18, 20 e 21 (slug del lanciatore, non nome della slice)', async () => {
    const { loadResidentialMembers } = await import('../scripts/residential/members.mjs');
    const http = (loadResidentialMembers() as Array<{ member: string; family: string }>).filter((member) => member.family === 'http').map((member) => member.member);
    expect(http.sort()).toEqual(['axa-svizzera', 'blatters-hotel', 'ffs-officine-ferrovie-federali', 'gasthofschuetzen-ch', 'grace-la-margna', 'ksml', 'stadtspital-zuerich', 'stellenpartner', 'stellentreff', 'vereinaklosters', 'ville-de-geneve']);
    const slugs = (group: string) => loadGroupPlan(group).members.map((member: { slug: string }) => member.slug);
    expect(slugs('10')).toContain('stellentreff');
    expect(slugs('11')).toContain('stellenpartner');
    expect(slugs('12')).toContain('axa');
    expect(slugs('15')).toContain('sbb');
    expect(slugs('18')).toContain('ksml');
    expect(slugs('20')).toContain('ville-de-geneve');
    expect(slugs('21')).toContain('stadtspital-zuerich');
  });
});
