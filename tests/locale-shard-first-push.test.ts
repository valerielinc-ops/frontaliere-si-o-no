import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const git = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
const publisher = resolve('scripts/lib/push-locale-shard.sh');

it.each(['present', 'unreadable', 'absent', 'concurrent'] as const)(
  'protects locale main after a clone failure when the remote is %s',
  (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'locale-shard-bootstrap-'));
    const remote = join(root, 'remote.git');
    const dist = join(root, 'dist');
    const runner = join(root, 'runner');
    const bin = join(root, 'bin');
    const gitCall = (...args: string[]) => execFileSync(git, args, { encoding: 'utf8' }).trim();
    try {
      for (const dir of [join(dist, 'en'), runner, bin]) mkdirSync(dir, { recursive: true });
      writeFileSync(join(dist, 'en/index.html'), 'new locale home\n');
      gitCall('init', '--bare', remote);
      const tree = execFileSync(git, ['-C', remote, 'mktree'], { input: '', encoding: 'utf8' }).trim();
      const previous = gitCall('-C', remote, '-c', 'user.name=Fixture',
        '-c', 'user.email=fixture@example.test', 'commit-tree', tree, '-m', 'Published');
      if (scenario === 'present' || scenario === 'unreadable') {
        gitCall('-C', remote, 'update-ref', 'refs/heads/main', previous);
      }
      writeFileSync(join(bin, 'git'), [
        '#!/usr/bin/env bash',
        'case "$1" in',
        '  clone) exit 128 ;;',
        '  ls-remote) if [ "$FIXTURE_SCENARIO" = unreadable ]; then exit 128; fi ;;',
        'esac',
        'if [ "$FIXTURE_SCENARIO" = concurrent ] && [ "$3" = push ]; then',
        '  "$FIXTURE_GIT" -C "$SHARD_REPO_OVERRIDE" update-ref refs/heads/main "$FIXTURE_TIP"',
        'fi',
        'exec "$FIXTURE_GIT" "$@"',
      ].join('\n'), { mode: 0o755 });
      const result = spawnSync('bash', [publisher, 'en', dist], {
        encoding: 'utf8', timeout: 15_000,
        env: {
          ...process.env, PATH: bin + delimiter + process.env.PATH,
          RUNNER_TEMP: runner, SHARD_REPO_OVERRIDE: remote,
          SHARD_EN_DEPLOY_KEY: 'local-fixture', SHARD_PUSH_MODE: 'full',
          SHARD_PUSH_RETRY_DELAY: '0', FIXTURE_GIT: git,
          FIXTURE_SCENARIO: scenario, FIXTURE_TIP: previous,
        },
      });
      const output = result.stdout + result.stderr;
      const tip = gitCall('-C', remote, 'rev-parse', 'refs/heads/main');
      if (scenario === 'absent') {
        expect(result.status, output).toBe(0);
        expect(gitCall('-C', remote, 'show', 'main:en/index.html')).toBe('new locale home');
      } else {
        expect(result.status, output).toBe(1);
        expect(tip).toBe(previous);
        expect(output).toContain(scenario === 'concurrent' ? 'stale info' : 'remote shrink baseline');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
