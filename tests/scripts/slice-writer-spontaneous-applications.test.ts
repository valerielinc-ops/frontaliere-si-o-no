// @vitest-environment node
/**
 * Observer: a runner that writes its slice through `writeJobsCrawlerSlice` /
 * `writeJobsCrawlerSliceVerified` (without `mergeAndDeduplicate` or the standard
 * pipeline) no longer persists a «Candidatura spontanea» as a vacancy.
 *
 * The writer runs in a child process on a temporary copy of its import closure
 * (same scheme as slice-writer-observation-heartbeat.test.ts). Every posting is
 * invented; no crawler slice and no live data are read.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASSEMBLE_AUX_DATA_INPUTS, listAssembleCodeClosure } from '../../scripts/assemble-jobs-dataset.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const KEY = 'farmacia-osservata';
const DAY = 86_400_000;
const NOW = Date.now();
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();

type Job = Record<string, any>;

let tmpRoot = '';

function description(n: number) {
  return [
    'Per', 'la', 'nostra', 'farmacia', 'cerchiamo', 'una', 'persona', 'motivata', 'con', 'esperienza', 'nella',
    'consulenza', 'alla', 'clientela', 'e', 'nella', 'gestione', 'delle', 'ordinazioni', 'Le', 'mansioni',
    'comprendono', 'la', 'preparazione', 'dei', 'medicamenti', 'il', 'controllo', 'delle', 'scorte', 'e', 'il',
    'servizio', 'alla', 'cassa', 'Offriamo', 'un', 'team', 'collegiale', 'orari', 'regolari', 'e', 'una',
    'formazione', 'accurata', 'Riferimento', String(n),
  ].join(' ');
}

function posting(n: number, overrides: Job = {}): Job {
  const title = `Assistente di farmacia ${n}`;
  const slug = `assistente-di-farmacia-${n}-farmacia-osservata-lugano`;
  return {
    id: `farmacia-osservata-${n}`,
    url: `https://jobs.farmacia-osservata.invalid/job/81${n}`,
    slug,
    slugByLocale: { it: slug },
    company: 'Farmacia Osservata',
    companyKey: KEY,
    title,
    sourceLang: 'it',
    titleByLocale: { it: title, de: `Pharmaassistent/in ${n}`, en: `Pharmacy assistant ${n}`, fr: `Assistant(e) en pharmacie ${n}` },
    description: description(n),
    descriptionByLocale: { it: description(n) },
    location: 'Lugano',
    addressLocality: 'Lugano',
    canton: 'TI',
    postedDate: daysAgo(2).slice(0, 10),
    firstSeenAt: daysAgo(120),
    source: 'Dedicated Parser',
    ...overrides,
  };
}

/** The application container of the same invented employer. */
function spontaneous(n: number, overrides: Job = {}): Job {
  const title = 'Candidatura spontanea';
  const slug = `candidatura-spontanea-${n}-farmacia-osservata-lugano`;
  return posting(900 + n, {
    id: `farmacia-osservata-spontanea-${n}`,
    url: `https://jobs.farmacia-osservata.invalid/job/spontanea-${n}`,
    slug,
    slugByLocale: { it: slug },
    title,
    titleByLocale: { it: title, de: 'Spontanbewerbung', en: 'Spontaneous application', fr: 'Candidature spontanée' },
    ...overrides,
  });
}

function walkFor(name: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name === name) found.push(abs);
    }
  };
  walk(tmpRoot);
  return found;
}

const sliceFiles = () => walkFor(`${KEY}.json`).filter((file) => file.includes(`${path.sep}jobs${path.sep}by-crawler${path.sep}`));
const sidecarFiles = () => walkFor(`${KEY}.json`).filter((file) => file.includes('spontaneous-channels'));

function readSlice(): Job[] {
  const files = sliceFiles();
  expect(files, 'exactly one slice written').toHaveLength(1);
  return JSON.parse(fs.readFileSync(files[0], 'utf8')).jobs as Job[];
}

function readChannels(): Job[] {
  const files = sidecarFiles();
  if (files.length === 0) return [];
  expect(files).toHaveLength(1);
  return JSON.parse(fs.readFileSync(files[0], 'utf8')).channels as Job[];
}

function resetData() {
  for (const file of [...sliceFiles(), ...sidecarFiles(), ...walkFor('result.json')]) fs.rmSync(file, { force: true });
}

type Result = { threw: { code?: string; message: string } | null; inputLength: number; validated: string[]; log: string };

/**
 * Runs `body` (a statement list, with `fresh` and `KEY` in scope) in a child
 * process. The slice and the sidecar stay on disk between runs, so a second run
 * sees the first one as its previous slice.
 */
function run(fresh: Job[], body: string, ci = true): Result {
  fs.writeFileSync(path.join(tmpRoot, 'fresh.json'), JSON.stringify(fresh));
  fs.writeFileSync(path.join(tmpRoot, 'write-slice.mjs'), [
    "import fs from 'node:fs';",
    "import { writeJobsCrawlerSlice, writeJobsCrawlerSliceVerified } from './scripts/assemble-jobs-dataset.mjs';",
    "const fresh = JSON.parse(fs.readFileSync('fresh.json', 'utf8'));",
    `const KEY = ${JSON.stringify(KEY)};`,
    'const validated = [];',
    'let threw = null;',
    'try {',
    body,
    '} catch (err) { threw = { code: err?.code, message: String(err?.message || err) }; }',
    "fs.writeFileSync('result.json', JSON.stringify({ threw, inputLength: fresh.length, validated }));",
  ].join('\n'));
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (name === 'GOOGLE_APPLICATION_CREDENTIALS' || name === 'GITHUB_ACTIONS' || name.startsWith('GITHUB_')) continue;
    env[name] = value;
  }
  // The commit helper's proof sidecar needs a CI run identity; a local run has none.
  if (ci) Object.assign(env, { GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '1' });
  const result = spawnSync(process.execPath, ['write-slice.mjs'], {
    cwd: tmpRoot,
    env: { ...env, SKIP_OWNERSHIP_GUARD: '1', CRAWLER_SLICE_ONLY: '1' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (result.status !== 0) {
    throw new Error(`write-slice.mjs exited ${result.status}\n${result.stdout}\n${result.stderr}`);
  }
  const parsed = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'result.json'), 'utf8'));
  return { ...parsed, log: `${result.stdout}\n${result.stderr}` };
}

// Seeds the previous slice as an earlier version of the writer left it: with the
// spontaneous rows inside (`divertSpontaneous: false` is the only way in).
const seed = (rows: Job[]) => run(rows, 'writeJobsCrawlerSlice(KEY, fresh, { divertSpontaneous: false });', false);

const ALIVE = "validated.push(...jobs.map((j) => j.id)); return jobs.map((j) => ({ id: j.id, valid: true, reason: 'ok' }));";
const DEAD = "validated.push(...jobs.map((j) => j.id)); return jobs.map((j) => ({ id: j.id, valid: false, definitive: true, reason: 'http-404' }));";
const verifiedWith = (validateBody: string) => `await writeJobsCrawlerSliceVerified(KEY, fresh, { isTargetJob: () => true, validate: async (jobs) => { ${validateBody} } });`;
const VERIFIED = 'await writeJobsCrawlerSliceVerified(KEY, fresh, { isTargetJob: () => true });';

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'slice-writer-spontaneous-'));
  for (const abs of listAssembleCodeClosure()) {
    if (!fs.existsSync(abs) || !abs.startsWith(REPO_ROOT + path.sep)) continue;
    const dest = path.join(tmpRoot, path.relative(REPO_ROOT, abs));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(abs, dest);
  }
  for (const rel of ASSEMBLE_AUX_DATA_INPUTS) {
    const src = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(src)) continue;
    const stat = fs.statSync(src);
    if (stat.isFile() && stat.size > 1_000_000) continue;
    fs.mkdirSync(path.dirname(path.join(tmpRoot, rel)), { recursive: true });
    fs.cpSync(src, path.join(tmpRoot, rel), { recursive: true });
  }
  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(tmpRoot, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(tmpRoot, 'package.json'), JSON.stringify({ type: 'module' }));
});

afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('slice writer: a spontaneous application is not persisted as a vacancy', () => {
  it('writeJobsCrawlerSlice: the ads stay, the container goes to the channel data, the input array is intact', () => {
    resetData();
    const out = run([posting(1), spontaneous(1), posting(2)], 'writeJobsCrawlerSlice(KEY, fresh);');

    expect(out.threw).toBeNull();
    expect(out.inputLength).toBe(3);
    expect(readSlice().map((job) => job.id).sort()).toEqual(['farmacia-osservata-1', 'farmacia-osservata-2']);
    const channels = readChannels();
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({ sourceCrawler: KEY, status: 'pending' });
    expect(channels[0].url).toContain('spontanea-1');
    expect(out.log).toContain('1 spontaneous-application entry left the vacancies');
  });

  it('writeJobsCrawlerSliceVerified: same outcome', () => {
    resetData();
    const out = run([posting(1), spontaneous(1), posting(2)], VERIFIED);

    expect(out.threw).toBeNull();
    expect(out.inputLength).toBe(3);
    expect(readSlice().map((job) => job.id).sort()).toEqual(['farmacia-osservata-1', 'farmacia-osservata-2']);
    expect(readChannels()).toHaveLength(1);
  });

  it('with a declared observation only the rows of that fetch are «seen in the feed»', () => {
    resetData();
    run([posting(1), spontaneous(1)], 'writeJobsCrawlerSlice(KEY, fresh, { observedJobs: [fresh[0]] });');
    expect(readChannels()[0].lastSeenAt).toBeNull();

    resetData();
    run([posting(1), spontaneous(1)], 'writeJobsCrawlerSlice(KEY, fresh, { observedJobs: [fresh[0], fresh[1]] });');
    expect(readChannels()[0].lastSeenAt).toEqual(expect.any(String));
  });

  it('without a declared observation a row in grace was not seen, any other row was', () => {
    resetData();
    run([posting(1), spontaneous(1, { crawlerMissStreak: 1 })], 'writeJobsCrawlerSlice(KEY, fresh);');
    expect(readChannels()[0].lastSeenAt).toBeNull();

    resetData();
    run([posting(1), spontaneous(1)], 'writeJobsCrawlerSlice(KEY, fresh);');
    expect(readChannels()[0].lastSeenAt).toEqual(expect.any(String));
  });

  it('a slice that held only spontaneous entries ends with zero vacancies and the round succeeds', () => {
    for (const call of ['writeJobsCrawlerSlice(KEY, fresh);', VERIFIED]) {
      resetData();
      seed([spontaneous(1), spontaneous(2)]);
      expect(readSlice()).toHaveLength(2);

      const out = run([spontaneous(1), spontaneous(2)], call);
      expect(out.threw).toBeNull();
      expect(readSlice()).toEqual([]);
      expect(readChannels()).toHaveLength(1);
    }
  });

  it('a local run (no CI run id) with stored spontaneous rows still writes: the proof sidecar is for the CI commit', () => {
    resetData();
    const ads = Array.from({ length: 4 }, (_, i) => posting(i + 1));
    seed([...ads, spontaneous(1)]);
    const out = run([...ads, spontaneous(1)], 'writeJobsCrawlerSlice(KEY, fresh);', false);
    expect(out.threw).toBeNull();
    expect(readSlice()).toHaveLength(4);
  });

  it('stored spontaneous rows leave next to untouched ads without a refusal', () => {
    resetData();
    const ads = Array.from({ length: 6 }, (_, i) => posting(i + 1));
    seed([...ads, spontaneous(1), spontaneous(2)]);
    const out = run([...ads, spontaneous(1), spontaneous(2)], 'writeJobsCrawlerSlice(KEY, fresh);');
    expect(out.threw).toBeNull();
    expect(readSlice()).toHaveLength(6);
  });
});

describe('slice writer: a real drop in the same round still trips the guard', () => {
  const stored = [...Array.from({ length: 10 }, (_, i) => posting(i + 1)), spontaneous(1)];
  const next = [posting(1), spontaneous(1)];

  it('direct function: refused, previous slice kept', () => {
    resetData();
    seed(stored);
    const out = run(next, 'writeJobsCrawlerSlice(KEY, fresh);');
    expect(out.threw?.code).toBe('SHRINK_GUARD_REFUSAL');
    expect(readSlice()).toHaveLength(11);
  });

  it('Verified: ads still alive at the source keep the guard standing; the spontaneous row is never probed', () => {
    resetData();
    seed(stored);
    const out = run(next, verifiedWith(ALIVE));
    expect(out.threw?.code).toBe('SHRINK_GUARD_REFUSAL');
    expect(readSlice()).toHaveLength(11);
    expect(out.validated).toHaveLength(9);
    expect(out.validated.some((id) => id.includes('spontanea'))).toBe(false);
  });

  it('Verified: ads proven gone at the source are accepted next to the spontaneous proof', () => {
    resetData();
    seed(stored);
    const out = run(next, verifiedWith(DEAD));
    expect(out.threw).toBeNull();
    expect(readSlice().map((job) => job.id)).toEqual(['farmacia-osservata-1']);
    expect(out.validated.some((id) => id.includes('spontanea'))).toBe(false);
    expect(readChannels()).toHaveLength(1);
  });
});

describe('slice writer: no spontaneous entry in the input changes nothing', () => {
  const stable = (file: string) => {
    const slice = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete slice.assembledAt;
    // clock-derived: the heartbeat and the deadline computed from it
    for (const job of slice.jobs) { delete job.crawledAt; delete job.validThrough; }
    return JSON.stringify(slice);
  };

  it('same bytes as the writer without the diversion, no sidecar, no log line', () => {
    resetData();
    const out = run([posting(1), posting(2), posting(3)], 'writeJobsCrawlerSlice(KEY, fresh);');
    const withDiversion = stable(sliceFiles()[0]);

    resetData();
    run([posting(1), posting(2), posting(3)], 'writeJobsCrawlerSlice(KEY, fresh, { divertSpontaneous: false });');
    const withoutDiversion = stable(sliceFiles()[0]);

    expect(JSON.parse(withDiversion).jobs).toHaveLength(3);
    const a = JSON.parse(withDiversion).jobs as Job[];
    const b = JSON.parse(withoutDiversion).jobs as Job[];
    for (let i = 0; i < a.length; i++) {
      const differing = Object.keys({ ...a[i], ...b[i] }).filter((key) => JSON.stringify(a[i][key]) !== JSON.stringify(b[i][key]));
      expect(differing).toEqual([]);
    }
    expect(withDiversion).toBe(withoutDiversion);
    expect(out.log).not.toContain('spontaneous-application');
    expect(sidecarFiles()).toEqual([]);
  });
});
