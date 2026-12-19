import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = resolve(__dirname, '..');
const SCRIPT = join(ROOT, 'scripts/lib/github-issue-creator.mjs');
const TITLE = 'Tracking GA4: calo di sessioni o eventi con traffico edge stabile';
const SUFFIXED_TITLE = `${TITLE} (duplicate)`;
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeGhStub(openIssues: Array<Record<string, unknown>>) {
  const dir = mkdtempSync(join(tmpdir(), 'tracking-exact-title-gh-'));
  dirs.push(dir);
  const log = join(dir, 'calls.jsonl');
  writeFileSync(join(dir, 'gh'), `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'issue' && args[1] === 'list') {
  const stateIndex = args.indexOf('--state');
  process.stdout.write(stateIndex >= 0 && args[stateIndex + 1] === 'open' ? ${JSON.stringify(JSON.stringify(openIssues))} : '[]');
  process.exit(0);
}
if (args[0] === 'issue' && args[1] === 'view') {
  process.stdout.write(JSON.stringify({ state: 'CLOSED', title: ${JSON.stringify(TITLE)} }));
  process.exit(0);
}
if (args[0] === 'issue' && args[1] === 'close') process.stdout.write('closed');
else if (args[0] === 'issue' && args[1] === 'comment') process.stdout.write('commented');
else if (args[0] === 'issue' && args[1] === 'create') process.stdout.write('https://github.com/o/r/issues/900');
else process.stdout.write('');
` , { mode: 0o755 });
  chmodSync(join(dir, 'gh'), 0o755);
  return { dir, log };
}

function runCli(stub: { dir: string; log: string }, mode: 'open' | 'resolve') {
  const args = [
    SCRIPT,
    '--title', TITLE,
    '--exact-title',
    '--workflow', 'tracking-health-monitor',
    ...(mode === 'open'
      ? ['--description', 'tracking alarm', '--priority', '1', '--label', 'Bug', '--no-reopen']
      : ['--resolve']),
  ];
  const result = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${stub.dir}:${process.env.PATH}`, GH_REPO: 'o/r' },
  });
  const calls: string[][] = readFileSync(stub.log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
  return { result, calls };
}

describe('github-issue-creator CLI exact-title mode for the tracking monitor', () => {
  const exactIssue = { number: 41, title: TITLE, url: 'https://github.com/o/r/issues/41', state: 'OPEN' };
  const suffixedIssue = { number: 42, title: SUFFIXED_TITLE, url: 'https://github.com/o/r/issues/42', state: 'OPEN' };

  it('opens/updates the exact long title without selecting its suffixed sibling', () => {
    const stub = makeGhStub([suffixedIssue, exactIssue]);
    const { result, calls } = runCli(stub, 'open');

    expect(result.status).toBe(0);
    const comment = calls.find((args) => args[0] === 'issue' && args[1] === 'comment');
    expect(comment?.[2]).toBe('41');
    expect(calls.some((args) => args[0] === 'issue' && args[1] === 'create')).toBe(false);
    expect(calls.some((args) => args[0] === 'issue' && args[1] === 'edit' && args[2] === '42')).toBe(false);
  });

  it('opens a new canonical issue when only the suffixed sibling exists', () => {
    const stub = makeGhStub([suffixedIssue]);
    const { result, calls } = runCli(stub, 'open');

    expect(result.status).toBe(0);
    expect(calls.some((args) => args[0] === 'issue' && args[1] === 'create')).toBe(true);
    expect(calls.some((args) => args[0] === 'issue' && args[1] === 'comment' && args[2] === '42')).toBe(false);
  });

  it('resolves only the exact long title and leaves a suffixed sibling open', () => {
    const stub = makeGhStub([suffixedIssue, exactIssue]);
    const { result, calls } = runCli(stub, 'resolve');

    expect(result.status).toBe(0);
    const close = calls.find((args) => args[0] === 'issue' && args[1] === 'close');
    expect(close?.[2]).toBe('41');
    expect(calls.some((args) => args[0] === 'issue' && args[1] === 'close' && args[2] === '42')).toBe(false);
  });

  it('fails closed when only the suffixed title exists', () => {
    const stub = makeGhStub([suffixedIssue]);
    const { result, calls } = runCli(stub, 'resolve');

    expect(result.status).toBe(0);
    expect(calls.some((args) => args[0] === 'issue' && args[1] === 'close')).toBe(false);
    expect(calls.some((args) => args[0] === 'issue' && args[1] === 'comment')).toBe(false);
  });
});
