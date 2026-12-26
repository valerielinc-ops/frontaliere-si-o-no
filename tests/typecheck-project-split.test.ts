import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const GATE = 'scripts/ci/check-typecheck-baseline.mjs';
let checkout: string;

function write(relative: string, text: string) {
  const file = path.join(checkout, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

beforeEach(() => {
  checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'typecheck-project-split-'));
  for (const relative of [
    GATE,
    'scripts/ci/corpus-ahead-check.mjs',
    'scripts/ci/lib/typecheck-sparse.mjs',
    'scripts/ci/lib/corpus-account-pause.mjs',
    'scripts/lib/corpus-identity.mjs',
    'scripts/lib/corpus-identity.json',
  ]) {
    write(relative, fs.readFileSync(path.join(ROOT, relative), 'utf8'));
  }
  write('data/blog-articles-data.ts', '');
  write('data/swiss-articles-data.ts', '');
  write('public/.nojekyll', '');
  write('data/typecheck-baseline.json', JSON.stringify({
    blocking: {}, advisoryTotal: 0, blockingTotal: 0, total: 0,
  }));
  write('node_modules/typescript/bin/tsc', `
    const project = require('node:path').basename(process.argv.at(-1));
    const advisory = project === 'tsconfig.ci-tests.json';
    const mode = process.env.FAKE_TSC_MODE;
    if ((advisory && ['advisory-abort', 'regression-and-advisory-abort'].includes(mode)) || (!advisory && mode === 'blocking-abort')) {
      process.kill(process.pid, 'SIGABRT');
    }
    if (!advisory && mode === 'bad-status') process.exit(3);
    if (!advisory && mode === 'zero-files') process.exit(0);
    if (!advisory && mode === 'regression-and-advisory-abort') {
      console.log('services/example.ts(1,1): error TS2322: fake regression');
      process.exitCode = 2;
    }
    if (advisory) {
      console.log('tests/example.ts(1,1): error TS2322: fake test error');
      process.exitCode = 2;
    }
    console.log(process.cwd() + '/' + (advisory ? 'tests/example.ts' : 'services/example.ts'));
  `);
});

afterEach(() => {
  fs.rmSync(checkout, { recursive: true, force: true });
});

function run(event: string, mode = '', args: string[] = [], ref?: string) {
  return spawnSync(process.execPath, [GATE, ...args], {
    cwd: checkout,
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_ACTIONS: event ? 'true' : 'false',
      GITHUB_EVENT_NAME: event,
      GITHUB_REF: ref ?? (event === 'push' ? 'refs/heads/main' : 'refs/pull/42/merge'),
      FAKE_TSC_MODE: mode,
    },
  });
}

describe('separazione dei progetti typecheck in CI', () => {
  it.each([
    ['pull_request', 'refs/pull/42/merge'],
    ['push', 'refs/heads/other'],
    ['workflow_dispatch', 'refs/heads/main'],
  ])('salta la misura informativa su %s (%s)', (event, ref) => {
    const result = run(event, 'advisory-abort', [], ref);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('tests/ è misurato sui push a main');
    expect(result.stdout).not.toContain('::warning');
  });

  it('misura entrambi i progetti sui push a main', () => {
    const result = run('push');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('::warning title=Typecheck (tests/)::+1');
    expect(result.stdout).toContain('current_errors=0 file_count=1');
  });

  it('se tsc abortisce nel progetto informativo, segnala la mancata misura', () => {
    const result = run('push', 'advisory-abort');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('::warning title=Typecheck (tests/)::tests/ non misurati');
    expect(result.stdout).toContain('signal=SIGABRT');
    expect(result.stdout).toContain('bloccanti 0, tests/ non misurati');
  });

  it('una regressione bloccante resta rossa anche quando la misura informativa abortisce', () => {
    const result = run('push', 'regression-and-advisory-abort');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('services/example.ts: 0 → 1');
    expect(result.stdout).toContain('::warning title=Typecheck (tests/)::tests/ non misurati');
  });

  it.each([
    ['blocking-abort', 'signal=SIGABRT'],
    ['bad-status', 'status=3'],
    ['zero-files', 'zero file'],
  ])('rifiuta la misura bloccante in caso di %s', (mode, diagnostic) => {
    const result = run('pull_request', mode);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(diagnostic);
  });

  it('mantiene i diagnostici informativi nelle misure locali esplicite', () => {
    const listed = run('', '', ['--list']);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain('tests/example.ts(1): TS2322');

    const json = run('', '', ['--json']);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ advisoryTotal: 1, total: 1, fileCount: 1 });

    const refreshed = run('', '', ['--write-baseline']);
    expect(refreshed.status).toBe(0);
    const baseline = JSON.parse(fs.readFileSync(path.join(checkout, 'data/typecheck-baseline.json'), 'utf8'));
    expect(baseline).toMatchObject({ advisoryTotal: 1, blockingTotal: 0, total: 1 });
  });
});
