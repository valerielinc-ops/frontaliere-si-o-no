import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isGitHubActionsFailureIssue } from '../scripts/ci/close-recovered-failure-issues.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ci', 'close-recovered-failure-issues.mjs');

describe('GitHub Actions failure recovery ownership', () => {
  let tmpDir: string;

  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not route an externally owned corpus-runner alert by its workflow-shaped title', () => {
    expect(isGitHubActionsFailureIssue({
      title: 'Workflow Failure: Corpus backup (R2 offsite)',
      labels: [{ name: 'bug' }, { name: 'corpus-runner' }],
    })).toBe(false);
    expect(isGitHubActionsFailureIssue({
      title: 'Workflow Failure: Corpus backup (R2 offsite)',
      labels: [{ name: 'Corpus-Runner' }],
    })).toBe(false);
  });

  it('keeps ordinary workflow failure issues eligible when they have unrelated labels', () => {
    expect(isGitHubActionsFailureIssue({
      title: 'Workflow Failure: Tracking health monitor',
      labels: [{ name: 'automation' }, { name: 'agent:triaged' }],
    })).toBe(true);
  });

  it('uses the exact ownership label and ignores unrelated issue titles', () => {
    expect(isGitHubActionsFailureIssue({
      title: 'CI Failure: Corpus backup',
      labels: ['corpus-runner-shadow'],
    })).toBe(true);
    expect(isGitHubActionsFailureIssue({
      title: 'Corpus backup alert',
      labels: ['corpus-runner'],
    })).toBe(false);
  });

  it('does not query GitHub Actions history for a corpus-runner failure issue', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'failure-owner-filter-'));
    const fakeGh = path.join(tmpDir, 'gh');
    const ghLog = path.join(tmpDir, 'gh.log');
    const verdictsPath = path.join(tmpDir, 'verdicts.json');
    const issueList = JSON.stringify([{
      number: 22403,
      title: 'Workflow Failure: Corpus backup (R2 offsite)',
      body: '',
      labels: [{ name: 'bug' }, { name: 'corpus-runner' }],
    }, {
      number: 22404,
      title: 'CI Failure: Corpus runner redelivery',
      body: '',
      labels: [{ name: 'Corpus-Runner' }],
    }]);
    fs.writeFileSync(fakeGh, [
      '#!/bin/sh',
      'set -eu',
      'printf "%s\\n" "$*" >> "$FAKE_GH_LOG"',
      'if [ "$1" = "issue" ] && [ "$2" = "list" ]; then',
      `  printf '%s\\n' '${issueList}'`,
      '  exit 0',
      'fi',
      'printf "unexpected gh invocation: %s\\n" "$*" >&2',
      'exit 91',
    ].join('\n'));
    fs.chmodSync(fakeGh, 0o755);

    const result = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--verdicts-out', verdictsPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${tmpDir}:${process.env.PATH ?? ''}`,
        FAKE_GH_LOG: ghLog,
        GH_REPO: 'valerielinc-ops/frontaliere-si-o-no',
        GITHUB_REPOSITORY: 'valerielinc-ops/frontaliere-si-o-no',
        GITHUB_STEP_SUMMARY: '',
      },
    });

    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(JSON.parse(fs.readFileSync(verdictsPath, 'utf8'))).toEqual([]);
    expect(fs.readFileSync(ghLog, 'utf8').trim()).toMatch(/^issue list\b/);
    expect(fs.readFileSync(ghLog, 'utf8')).not.toContain('run list');
  });
});
