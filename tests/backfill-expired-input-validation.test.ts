// @vitest-environment node
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceScripts = path.join(projectRoot, 'scripts');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

function git(root: string, args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: root,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
}

function commit(root: string, message: string) {
  git(root, ['add', 'data/jobs']);
  git(root, ['commit', '-qm', message]);
}

function createWorkspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'backfill-expired-invalid-slice-'));
  for (const entry of readdirSync(projectRoot)) {
    if (entry.startsWith('.') || ['data', 'scripts', 'tests'].includes(entry)) continue;
    const source = path.join(projectRoot, entry);
    const target = path.join(root, entry);
    symlinkSync(source, target, lstatSync(source).isDirectory() ? 'dir' : 'file');
  }
  cpSync(sourceScripts, path.join(root, 'scripts'), { recursive: true });
  const workspaceData = path.join(root, 'data');
  mkdirSync(workspaceData, { recursive: true });
  for (const entry of readdirSync(path.join(projectRoot, 'data'))) {
    if (entry === 'jobs') continue;
    symlinkSync(path.join(projectRoot, 'data', entry), path.join(workspaceData, entry));
  }
  const activePath = path.join(root, 'data/jobs/by-crawler/acme.json');
  const expiredPath = path.join(root, 'data/jobs/expired/by-crawler/acme.json');
  mkdirSync(path.dirname(activePath), { recursive: true });
  mkdirSync(path.dirname(expiredPath), { recursive: true });
  git(root, ['init', '-q', '-b', 'main']);
  writeFileSync(activePath, '[]\n');
  writeFileSync(expiredPath, `${JSON.stringify([{
    slug: 'existing-expired-posting',
    title: 'Existing expired posting',
    expiredAt: daysAgo(4),
  }], null, 2)}\n`);
  commit(root, 'seed valid slices');
  return { root, activePath, expiredPath };
}

function invokeNode(scriptPath: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd,
      encoding: 'utf8',
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const result = error as NodeJS.ErrnoException & {
      status?: number;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
    };
    return {
      status: result.status ?? 1,
      stdout: Buffer.isBuffer(result.stdout) ? result.stdout.toString('utf8') : String(result.stdout || ''),
      stderr: Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : String(result.stderr || ''),
    };
  }
}

function runDryRun(root: string, expectedCommits: string | string[] = []) {
  const reportPath = path.join(root, 'dry-run.json');
  const routeEvidencePath = path.join(root, 'routes.jsonl');
  const summaryPath = path.join(root, 'summary.json');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DRY_RUN: '1',
    CRAWLER_KEYS: 'acme',
    HISTORY_SINCE: 'all',
    MAX_COMMITS: '0',
    BACKFILL_REPORT_PATH: reportPath,
    BACKFILL_ROUTE_EVIDENCE_PATH: routeEvidencePath,
  };
  const backfill = invokeNode(path.join(root, 'scripts/backfill-expired-from-history.mjs'), [], root, env);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const summaryArgs = [
    '--input', reportPath,
    '--output', summaryPath,
    '--route-evidence', routeEvidencePath,
    '--expected-keys', 'acme',
    '--expected-history-since', 'all',
  ];
  for (const expectedCommit of Array.isArray(expectedCommits) ? expectedCommits : [expectedCommits]) {
    summaryArgs.push('--expected-commits', expectedCommit);
  }
  const summary = invokeNode(
    path.join(root, 'scripts/ci/summarize-backfill-dry-run.mjs'),
    summaryArgs,
    root,
    env,
  );
  return {
    backfill,
    report,
    summary,
    summaryReport: existsSync(summaryPath) ? JSON.parse(readFileSync(summaryPath, 'utf8')) : null,
  };
}

const malformedCases = [
  { location: 'current', contents: '{ malformed', problem: 'contains malformed JSON' },
  { location: 'current', contents: '{}', problem: 'unsupported JSON shape' },
  { location: 'history', contents: '{ malformed', problem: 'contains malformed JSON' },
  { location: 'history', contents: '{"unsupported":true}', problem: 'unsupported JSON shape' },
] as const;

describe('backfill-expired slice input validation', () => {
  it.each(malformedCases)('$location slice with $problem fails the dry-run closed', (scenario) => {
    const { root, activePath, expiredPath } = createWorkspace();
    try {
      if (scenario.location === 'history') {
        writeFileSync(activePath, scenario.contents);
        commit(root, 'add malformed historical slice');
        writeFileSync(activePath, '[]\n');
      } else {
        writeFileSync(activePath, scenario.contents);
      }
      const archiveBefore = readFileSync(expiredPath);

      const result = runDryRun(root);

      expect(result.backfill.status).toBe(1);
      expect(result.report.complete).toBe(false);
      expect(result.report.missing).toEqual(['acme']);
      expect(result.report.errors).toHaveLength(1);
      expect(result.report.errors[0].crawlerKey).toBe('acme');
      expect(result.report.errors[0].error).toContain('data/jobs/by-crawler/acme.json');
      expect(result.report.errors[0].error).toContain(scenario.problem);
      expect(result.summary.status).toBe(1);
      expect(result.summaryReport.complete).toBe(false);
      expect(result.summaryReport.missing).toContain('acme');
      expect(readFileSync(expiredPath)).toEqual(archiveBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails the dry-run gate on an expected-commit crawler typo without writing the archive', () => {
    const { root, expiredPath } = createWorkspace();
    try {
      const archiveBefore = readFileSync(expiredPath);

      const result = runDryRun(root, 'acme-typo=672');

      expect(result.backfill.status).toBe(0);
      expect(result.report.complete).toBe(true);
      expect(result.summary.status).toBe(1);
      expect(result.summaryReport.complete).toBe(false);
      expect(result.summaryReport.errors.join('\n')).toContain('outside the workset: acme-typo');
      expect(readFileSync(expiredPath)).toEqual(archiveBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed on a prototype key in expected commit counts', () => {
    const { root, expiredPath } = createWorkspace();
    try {
      const archiveBefore = readFileSync(expiredPath);

      const result = runDryRun(root, '__proto__=672');

      expect(result.backfill.status).toBe(0);
      expect(result.summary.status).toBe(1);
      expect(result.summaryReport?.complete).toBe(false);
      expect(result.summaryReport?.errors.join('\n')).toContain('outside the workset: __proto__');
      expect(readFileSync(expiredPath)).toEqual(archiveBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    { values: ['acme=672=1'], description: 'an extra equals sign' },
    { values: ['acme=672', 'acme=1'], description: 'a repeated crawler key' },
  ])('rejects expected commit specifications with $description', ({ values }) => {
    const { root, expiredPath } = createWorkspace();
    try {
      const archiveBefore = readFileSync(expiredPath);

      const result = runDryRun(root, values);

      expect(result.backfill.status).toBe(0);
      expect(result.summary.status).toBe(1);
      expect(result.summary.stderr).toContain('Invalid or duplicate --expected-commits value');
      expect(result.summaryReport).toBeNull();
      expect(readFileSync(expiredPath)).toEqual(archiveBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
