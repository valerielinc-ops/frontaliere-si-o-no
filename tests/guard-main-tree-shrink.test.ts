// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { countTrackedPaths, evaluateTreeCounts, guardTreeShrink, resolveCommitRevision } from '../scripts/ci/guard-main-tree-shrink.mjs';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

describe('main tree shrink guard', () => {
  it('rejects the incident-sized collapse from tens of thousands of paths to one', () => {
    expect(evaluateTreeCounts(56_251, 1)).toMatchObject({
      removed: 56_250,
      suspicious: true,
    });
  });

  it('allows normal data updates and small repositories', () => {
    expect(evaluateTreeCounts(56_251, 56_000).suspicious).toBe(false);
    expect(evaluateTreeCounts(999, 1).suspicious).toBe(false);
  });

  it('counts tracked paths from commit trees without reading the working tree', () => {
    const repo = mkdtempSync(join(tmpdir(), 'main-tree-shrink-'));
    try {
      git(repo, ['init', '-q']);
      git(repo, ['config', 'user.name', 'Fixture']);
      git(repo, ['config', 'user.email', 'fixture@example.invalid']);
      for (let index = 0; index < 1_001; index++) {
        writeFileSync(join(repo, `tracked-${index}.txt`), 'x');
      }
      git(repo, ['add', '.']);
      git(repo, ['commit', '-q', '-m', 'large tree']);
      const before = git(repo, ['rev-parse', 'HEAD']);
      expect(countTrackedPaths(before, repo)).toBe(1_001);

      for (let index = 1; index < 1_001; index++) rmSync(join(repo, `tracked-${index}.txt`));
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-q', '-m', 'catastrophic shrink']);
      const after = git(repo, ['rev-parse', 'HEAD']);
      expect(guardTreeShrink(before, after, repo).suspicious).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('rejects abbreviated object IDs in a SHA-256 repository', () => {
    const repo = mkdtempSync(join(tmpdir(), 'main-tree-shrink-sha256-'));
    try {
      git(repo, ['init', '-q', '--object-format=sha256']);
      git(repo, ['config', 'user.name', 'Fixture']);
      git(repo, ['config', 'user.email', 'fixture@example.invalid']);
      writeFileSync(join(repo, 'tracked.txt'), 'x');
      git(repo, ['add', '.']);
      git(repo, ['commit', '-q', '-m', 'sha256 tree']);
      const head = git(repo, ['rev-parse', 'HEAD']);
      const abbreviated = head.slice(0, 40);

      expect(head).toHaveLength(64);
      expect(() => countTrackedPaths(abbreviated, repo)).toThrow(/64-character Git object ID/u);
      expect(() => resolveCommitRevision(abbreviated, repo)).toThrow(/full 64-character Git object ID or a named ref/u);
      git(repo, ['branch', abbreviated]);
      expect(resolveCommitRevision(abbreviated, repo)).toBe(head);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('guards both git-commit-data main push paths', () => {
    const script = readFileSync(new URL('../scripts/lib/git-commit-data.sh', import.meta.url), 'utf8');
    const assertGuardPrecedesItsPush = (guardCall: string, lease: string, refspec: string) => {
      const guard = script.indexOf(guardCall);
      expect(guard).toBeGreaterThanOrEqual(0);
      if (guard < 0) return;

      const push = script.indexOf('git -c pack.window=0 -c pack.threads=1 push --no-thin', guard);
      expect(push).toBeGreaterThan(guard);
      if (push < 0) return;

      const pushEnd = script.indexOf(' 2>&1)', push);
      expect(pushEnd).toBeGreaterThan(push);
      if (pushEnd < 0) return;

      const pushCommand = script.slice(push, pushEnd);
      expect(pushCommand).toContain(lease);
      expect(pushCommand).toContain(refspec);
    };

    assertGuardPrecedesItsPush(
      'main_push_guard_check "$remote_sha" "$new_commit" "$guard_timeout"',
      '"--force-with-lease=refs/heads/main:${remote_sha}"',
      '"${new_commit}:refs/heads/main"',
    );
    assertGuardPrecedesItsPush(
      'main_push_guard_check "$PUSH_BASE_SHA" "$PUSH_CANDIDATE_SHA" "$GUARD_TIMEOUT"',
      '"--force-with-lease=refs/heads/main:${PUSH_BASE_SHA}"',
      '"${PUSH_CANDIDATE_SHA}:refs/heads/main"',
    );
  });
});


it('verifies an accepted push after one stale read without repeating the write', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'main-tree-readback-'));
  try {
    const remote = join(fixture, 'remote.git');
    const repo = join(fixture, 'repo');
    git(fixture, ['init', '--bare', '-q', remote]);
    git(fixture, ['init', '-q', '-b', 'main', repo]);
    git(repo, ['config', 'user.name', 'Fixture']);
    git(repo, ['config', 'user.email', 'fixture@example.invalid']);
    git(repo, ['commit', '--allow-empty', '-qm', 'base']);
    git(repo, ['push', '-q', remote, 'main']);
    git(repo, ['commit', '--allow-empty', '-qm', 'candidate']);
    const candidate = git(repo, ['rev-parse', 'HEAD']);
    const trace = join(fixture, 'git-calls');
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(fixture, 'git'), `#!/bin/sh
case "$1" in
  fetch)
    printf 'fetch\n' >> "$GUARD_TEST_TRACE"
    if [ "$(grep -c '^fetch$' "$GUARD_TEST_TRACE")" -eq 2 ]; then exit 0; fi ;;
  push) printf 'push\n' >> "$GUARD_TEST_TRACE" ;;
esac
exec "$GUARD_TEST_REAL_GIT" "$@"
`, { mode: 0o755 });
    const guard = fileURLToPath(new URL('../scripts/ci/guard-main-tree-shrink.mjs', import.meta.url));
    const result = execFileSync(process.execPath, [guard, '--push-main', '--remote', remote, '--target', 'main', '--after', candidate], {
      cwd: repo, encoding: 'utf8',
      env: { ...process.env, PATH: `${fixture}:${process.env.PATH}`, GUARD_TEST_TRACE: trace, GUARD_TEST_REAL_GIT: realGit },
    });
    expect(result).toContain('guarded main push:');
    expect(readFileSync(trace, 'utf8').trim().split('\n')).toEqual(['fetch', 'push', 'fetch', 'fetch']);
    expect(git(remote, ['rev-parse', 'refs/heads/main'])).toBe(candidate);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
