// @vitest-environment node
/**
 * Commit intermedio di un gruppo di crawler: quando ha finito il 90% dei membri i loro dati partono subito,
 * quelli dei rimasti seguono alla fine, una volta sola. Il giro usa `git-commit-data.sh` e il finalizzatore veri
 * su un repository temporaneo con remoto locale.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  earlyCommitThreshold,
  loadGroupPlan,
  runGroup,
  waitForEarlyMembers,
} from '../scripts/ci/crawler-group-launcher.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const TOKEN = '9001-1';
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'early-commit-'));
  roots.push(root);
  return root;
}

const slice = (id: string) => `data/jobs/by-crawler/${id}.json`;
const rows = (value: string) => `[{"id":"${value}"}]\n`;

type Options = {
  size: number;
  /** Membri che aspettano il file `release` prima di finire. */
  hung?: string[];
  /** Membri che falliscono: nessun descrittore, stato 1. */
  failing?: string[];
  /** Il remoto rifiuta il primo push. */
  rejectFirstPush?: boolean;
};

function fixture({ size, hung = [], failing = [], rejectFirstPush = false }: Options) {
  const root = tempRoot();
  const origin = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const other = join(root, 'other');
  const runner = join(root, 'runner');
  mkdirSync(runner);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const identity = (cwd: string) => {
    git(cwd, 'config', 'user.email', 'test@example.com');
    git(cwd, 'config', 'user.name', 'Test');
  };
  git(root, 'init', '-q', '--bare', '--initial-branch=main', origin);
  git(root, 'clone', '-q', origin, repo);
  identity(repo);
  const ids = Array.from({ length: size }, (_, i) => `m${String(i + 1).padStart(2, '0')}`);
  mkdirSync(join(repo, 'data/jobs/by-crawler'), { recursive: true });
  for (const id of ids) writeFileSync(join(repo, slice(id)), '[]\n');
  git(repo, 'add', 'data');
  git(repo, 'commit', '-qm', 'seed');
  git(repo, 'push', '-q', 'origin', 'HEAD:main');
  const base = git(repo, 'rev-parse', 'HEAD');
  symlinkSync(join(ROOT, 'scripts'), join(repo, 'scripts'), 'dir');
  if (rejectFirstPush) {
    const flag = join(root, 'reject');
    writeFileSync(flag, '1\n');
    const hook = join(origin, 'hooks', 'pre-receive');
    writeFileSync(hook, `#!/bin/sh\nif [ -e '${flag}' ]; then rm '${flag}'; exit 1; fi\nexit 0\n`);
    chmodSync(hook, 0o755);
  }

  const state = join(runner, 'crawler-generation', 'group-07');
  const member = (id: string) => ({
    slug: id,
    crawlerId: id,
    slice: slice(id),
    minutes: 5,
    relayInYaml: false,
    command: 'true',
    launch: {
      run: [
        `state="${state}"; mkdir -p "$state"`,
        '(',
        // Se il test fallisce la cartella sparisce: le attese finiscono invece di restare orfane.
        hung.includes(id) ? `while [ ! -e '${join(root, 'release')}' ] && [ -d '${root}' ]; do sleep 0.1; done` : ':',
        failing.includes(id)
          ? `echo 1 > "$state/${id}.status"`
          : [
            `printf '[{"id":"${id}-new"}]\\n' > ${slice(id)}`,
            `CRAWLER_GROUP_DEFER_COMMIT=1 JOBS_HOUSEKEEPING_SCOPE=${id} JOBS_SLICE_FILE=${slice(id)} bash scripts/lib/git-commit-data.sh --slice-only 'update ${id}'`,
            `echo $? > "$state/${id}.status"`,
          ].join('\n'),
        `) > "$state/${id}.log" 2>&1 < /dev/null &`,
        `echo $! > "$state/${id}.pid"`,
      ].join('\n'),
    },
    result: { run: `while [ ! -s "${state}/${id}.status" ] && [ -d "${state}" ]; do sleep 0.1; done` },
  });

  const real = loadGroupPlan('07');
  const commitLog = join(runner, 'commit.log');
  const plan = {
    group: '07',
    jobEnv: {
      CRAWLER_GROUP_COMMIT_DIR: 'crawler-generation/commit-batch',
      CRAWLER_GENERATION_RECEIPT_DIR: 'crawler-generation/receipts',
      CRAWLER_GENERATION_TOKEN: TOKEN,
    },
    members: ids.map(member),
    sharedLauncher: { run: 'true' },
    aggregate: { run: 'echo wait_outcome=success >> "$GITHUB_OUTPUT"' },
    commit: { run: `exec >> '${commitLog}' 2>&1\necho COMMIT-STEP\n${real.commit.run}` },
    finalizer: {
      ...real.finalizer,
      env: {
        ...real.finalizer.env,
        CRAWLER_GENERATION_EXPECTED_CRAWLERS: JSON.stringify(ids.map((id) => ({ crawlerId: id, primarySlice: slice(id) }))),
      },
    },
    ledger: { run: 'true' },
    failGate: { run: 'true' },
  };

  const commitDir = join(runner, 'crawler-generation', 'commit-batch');
  const lines: string[] = [];
  const seenByHook: string[][] = [];
  const start = () => runGroup({
    group: '07',
    mode: 'commit',
    waveId: '9001',
    token: TOKEN,
    stateDir: runner,
    workDir: repo,
    plan: plan as never,
    log: (line: string) => { lines.push(line); },
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      GIT_TERMINAL_PROMPT: '0',
      DATA_PIPELINE_LEASE: '0',
      SKIP_AI_TRANSLATION: '1',
      SLUG_HISTORY_SUMMARY_FILE: join(root, 'no-summary.txt'),
      GOOGLE_APPLICATION_CREDENTIALS: '',
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      GITHUB_PAT: '',
      APP_TOKEN: '',
      MAX_PUSH_ATTEMPTS: '1',
    },
    hooks: {
      beforeCommit: async (env: Record<string, string>) => {
        const dir = resolve(runner, env.CRAWLER_GROUP_COMMIT_DIR);
        const crawlers = readdirSync(dir).filter((name) => name.endsWith('.json') && !name.endsWith('.claim.json')).map((name) => name.slice(0, -5));
        seenByHook.push(crawlers.sort());
        // Come il filtro dei timestamp: riporta un file del worktree alla base prima del commit.
        if (crawlers.includes('m01')) writeFileSync(join(repo, slice('m01')), '[]\n');
        return 0;
      },
    },
  });

  // Il commit puo' riscrivere il JSON indentato: si confrontano gli id, non i byte.
  const published = (ref: string, id: string): string[] => JSON.parse(git(origin, 'show', `${ref}:${slice(id)}`)).map((row: { id: string }) => row.id);
  return {
    root, repo, origin, other, runner, ids, base, git, identity, start, lines, seenByHook, published, commitDir,
    release: () => writeFileSync(join(root, 'release'), '1\n'),
    commitSteps: () => (existsSync(commitLog) ? readFileSync(commitLog, 'utf8').split('\n').filter((line) => line === 'COMMIT-STEP').length : 0),
    newCommits: () => git(origin, 'rev-list', '--reverse', `${base}..main`).split('\n').filter(Boolean),
    changed: (commit: string) => git(origin, 'diff-tree', '--no-commit-id', '--name-only', '-r', commit).split('\n').filter(Boolean),
    receipt: (id: string) => JSON.parse(readFileSync(join(runner, 'crawler-generation/receipts', `${id}.json`), 'utf8')),
    manifest: () => JSON.parse(readFileSync(join(runner, 'crawler-generation/crawler-group-07-terminal.json'), 'utf8')),
  };
}

async function until(condition: () => boolean, label: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`attesa scaduta: ${label}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

describe('commit intermedio di gruppo al 90% dei membri', () => {
  it('soglia: 90% per eccesso, sotto i 10 membri coincide col gruppo', () => {
    expect([1, 2, 9, 10, 11, 33, 70].map(earlyCommitThreshold)).toEqual([1, 2, 9, 9, 10, 30, 63]);
  });

  it('un membro appeso non blocca gli altri; il suo dato arriva dopo, una volta sola, e nessun dato vecchio torna', async () => {
    const f = fixture({ size: 10, hung: ['m10'] });
    const sharedIndex = f.git(f.repo, 'ls-files', '--stage');
    const run = f.start();
    let settled = false;
    void run.finally(() => { settled = true; });

    await until(() => f.newCommits().length === 1 && existsSync(join(f.runner, 'crawler-generation/receipts/m09.json')), 'primo commit');
    expect(settled).toBe(false);
    const [first] = f.newCommits();
    expect(f.changed(first)).toEqual(f.ids.slice(0, 9).map(slice));
    expect(f.published('main', 'm10')).toEqual([]);
    // Con un membro ancora al lavoro il commit non tocca l'indice condiviso ne' HEAD: per questo non
    // prende il lock dei commit dei membri.
    expect(f.git(f.repo, 'ls-files', '--stage')).toBe(sharedIndex);
    expect(f.git(f.repo, 'rev-parse', 'HEAD')).toBe(f.base);

    // Un altro scrittore aggiorna un membro gia' consegnato prima che il gruppo finisca.
    f.git(f.root, 'clone', '-q', f.origin, f.other);
    f.identity(f.other);
    writeFileSync(join(f.other, slice('m02')), rows('newer'));
    f.git(f.other, 'commit', '-qam', 'newer writer');
    f.git(f.other, 'push', '-q', 'origin', 'HEAD:main');

    f.release();
    const result = await run;

    expect(result.ok, f.lines.join('\n')).toBe(true);
    expect(result.earlyCommit).toEqual({ code: 0, members: f.ids.slice(0, 9) });
    expect(result.commit).toBe(0);
    const commits = f.newCommits();
    expect(commits).toHaveLength(3);
    expect(f.changed(commits[2])).toEqual([slice('m10')]);
    expect(f.published('main', 'm10')).toEqual(['m10-new']);
    expect(f.published('main', 'm02')).toEqual(['newer']);
    expect(f.commitSteps()).toBe(2);
    // Ogni membro passa dal filtro e dal commit una volta sola.
    expect(f.seenByHook).toEqual([f.ids.slice(0, 9), ['m10']]);
    expect(existsSync(join(f.commitDir, 'early'))).toBe(false);
    // I controlli di uscita leggono i file di questo giro, non quelli riportati alla base dal filtro.
    expect(readFileSync(join(f.repo, slice('m01')), 'utf8')).toBe(rows('m01-new'));
    // Il finalizzatore riunisce le ricevute dei due commit.
    expect(f.receipt('m01').commit).toBe(commits[0]);
    expect(f.receipt('m10').commit).toBe(commits[2]);
    expect(result.finalizer).toBe(0);
    const manifest = f.manifest();
    expect(manifest.reasons).toEqual([]);
    expect(manifest.valid).toBe(true);
  }, 120_000);

  it('se i rimasti falliscono non parte un secondo commit a vuoto e il gruppo resta consegnato', async () => {
    const f = fixture({ size: 10, hung: ['m10'], failing: ['m10'] });
    const run = f.start();
    await until(() => f.newCommits().length === 1, 'primo commit');
    f.release();
    const result = await run;

    expect(result.ok, f.lines.join('\n')).toBe(true);
    expect(result.commit).toBe(0);
    expect(f.commitSteps()).toBe(1);
    expect(f.newCommits()).toHaveLength(1);
    expect(result.finalizer).toBe(0);
  }, 120_000);

  it('primo push fallito: il commit di fine gruppo porta tutti i membri', async () => {
    const f = fixture({ size: 10, hung: ['m10'], rejectFirstPush: true });
    const run = f.start();
    await until(() => f.lines.some((line) => line.includes('commit intermedio non riuscito')), 'fallimento del primo push');
    expect(f.newCommits()).toHaveLength(0);
    f.release();
    const result = await run;

    expect(result.ok, f.lines.join('\n')).toBe(true);
    expect(result.earlyCommit?.code).not.toBe(0);
    const commits = f.newCommits();
    expect(commits).toHaveLength(1);
    expect(f.changed(commits[0])).toEqual(f.ids.map(slice));
    for (const id of f.ids) expect(f.receipt(id).commit).toBe(commits[0]);
    expect(f.manifest().reasons).toEqual([]);
  }, 120_000);

  it('gruppo di un membro: un solo commit', async () => {
    const f = fixture({ size: 1 });
    const result = await f.start();

    expect(result.ok, f.lines.join('\n')).toBe(true);
    expect(result.earlyCommit).toBeNull();
    expect(f.commitSteps()).toBe(1);
    expect(f.newCommits()).toHaveLength(1);
  }, 120_000);

  it('non aspetta la soglia se non e\' piu\' raggiungibile, ne\' anticipa se hanno finito tutti', async () => {
    const dir = tempRoot();
    const members = Array.from({ length: 10 }, (_, i) => ({ slug: `m${i}` }));
    for (const { slug } of members.slice(0, 8)) writeFileSync(join(dir, `${slug}.status`), '0\n');
    const sleep = async () => { throw new Error('non deve aspettare'); };
    // Due lanciatori morti senza stato: la soglia di 9 non arrivera' mai.
    expect(await waitForEarlyMembers({ members, memberStateDir: dir, sleep })).toBeNull();
    for (const { slug } of members.slice(8)) writeFileSync(join(dir, `${slug}.status`), '0\n');
    expect(await waitForEarlyMembers({ members, memberStateDir: dir, sleep })).toBeNull();
    rmSync(join(dir, 'm9.status'));
    writeFileSync(join(dir, 'm9.pid'), `${process.pid}\n`);
    expect(await waitForEarlyMembers({ members, memberStateDir: dir, sleep })).toEqual(members.slice(0, 9));
  });
});
