// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT_PATH = resolve(ROOT, 'scripts/lib/git-commit-data.sh');
const CRAWLER_ROSTER = JSON.parse(
  readFileSync(resolve(ROOT, 'scripts/ci/crawler-generation-roster.json'), 'utf8'),
) as { primarySlices: Record<string, string> };
const [REGISTERED_SLICE_PATH, NEW_REGISTERED_SLICE_PATH] = Object.values(CRAWLER_ROSTER.primarySlices);
if (!REGISTERED_SLICE_PATH || !NEW_REGISTERED_SLICE_PATH) {
  throw new Error('crawler generation roster has fewer than two primary slices');
}
const REGISTERED_SLICE_FILE = basename(REGISTERED_SLICE_PATH);

// The script uses `declare -A` (associative arrays), requiring bash 4+.
// CI (ubuntu-latest) ships bash 5 as the default `bash`. macOS ships bash 3.2
// as the default `/bin/bash` for licensing reasons — prefer a Homebrew bash
// if present so this test also runs for real on a macOS dev machine.
const BASH_BIN = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash'].find(existsSync) ?? 'bash';
const BASH_HAS_ASSOCIATIVE_ARRAYS = spawnSync(BASH_BIN, ['-c', 'declare -A supported=()']).status === 0;

function installHistoryApiStub(): string {
  const binDir = mkdtempSync(join(tmpdir(), 'git-commit-data-gh-stub-'));
  const ghPath = join(binDir, 'gh');
  writeFileSync(
    ghPath,
    '#!/bin/sh\n'
      + '[ "$1" = "api" ] || exit 64\n'
      + 'if [ -n "${GH_HISTORY_LOOKUP_EXPECTED_SHA:-}" ]; then\n'
      + '  matched=0\n'
      + '  for arg do\n'
      + '    case "$arg" in\n'
      + '      sha=*) [ "${arg#sha=}" = "$GH_HISTORY_LOOKUP_EXPECTED_SHA" ] && matched=1 ;;\n'
      + '    esac\n'
      + '  done\n'
      + '  [ "$matched" -eq 1 ] || { echo "unexpected history lookup SHA" >&2; exit 65; }\n'
      + 'fi\n'
      + 'if [ "${GH_HISTORY_LOOKUP_EXIT:-0}" -ne 0 ]; then exit "$GH_HISTORY_LOOKUP_EXIT"; fi\n'
      + 'printf "%s\\n" "${GH_HISTORY_LOOKUP_RESULT:-0}"\n',
  );
  chmodSync(ghPath, 0o755);
  return binDir;
}

// Regression coverage for cross-crawler commit misattribution: crawler-group
// workflows (post-#3701) run ~25 sibling crawlers concurrently against ONE
// shared checkout. Confirmed live on run 28852047487 — the SPITEX BASEL
// crawler's "Commit and push" step swept in and committed 5 siblings' dirty
// slice files (lindt-spruengli, sonarsource, stadt-luzern, usz, vista) under
// a commit attributed to "SPITEX BASEL" alone, because --slice-only mode's
// STANDARD_FILES staged whole shared directories (`data/jobs/by-crawler/`)
// rather than this crawler's own file. The fix scopes staging to exactly the
// invoking crawler's own file via JOBS_SLICE_FILE (already exported into every
// crawler-group background step's env for the crawler's own pipeline).
describe.skipIf(!BASH_HAS_ASSOCIATIVE_ARRAYS)('git-commit-data.sh --slice-only scoping via JOBS_SLICE_FILE', () => {
  it('commits only the invoking crawler\'s own slice, leaving a concurrently-dirty sibling slice uncommitted', () => {
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));

    try {
      // --initial-branch=main: for an empty repo, git's smart-protocol symref
      // advertisement means the SERVER's (origin's) default-branch name wins
      // on clone, regardless of the client's own init.defaultBranch config —
      // so this must be set on the bare origin itself, not on the clone. Machine/
      // CI-image default-branch naming varies (some default to 'master'), but
      // the script below pushes explicitly to 'main', so origin's one real
      // branch must actually be named 'main'.
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), '[]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      // Simulate two sibling crawlers, both mid-run in the same shared
      // checkout: crawler "a" (the one invoking git-commit-data.sh below) and
      // crawler "b" (a sibling that has already written its own slice but not
      // yet reached its own commit step).
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), '[{"id":"b1"}]\n');

      // Real script, not a reimplementation — tracks the actual shipped fix.
      execFileSync(
        BASH_BIN,
        [SCRIPT_PATH, '--slice-only', 'test commit'],
        {
          cwd: repoDir,
          env: {
            ...process.env,
            JOBS_SLICE_FILE: 'data/jobs/by-crawler/a.json',
            SKIP_AI_TRANSLATION: '1',
            SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
            GH_TOKEN: '',
            GITHUB_TOKEN: '',
            GITHUB_RUN_ID: '',
            GITHUB_REPOSITORY: '',
            GITHUB_OUTPUT: '',
          },
        },
      );

      // Assert on the PUSHED commit (origin/main), not local HEAD: the
      // grouped-isolated path deliberately never advances local refs (the
      // job's checkout must stay the 3-way merge base for later siblings),
      // so HEAD still points at the seed commit after a successful push.
      const committedFiles = execFileSync(
        'git',
        ['show', '--stat', '--format=', 'origin/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      );
      expect(committedFiles).toContain('a.json');
      expect(committedFiles).not.toContain('b.json');

      // Sibling's own dirty file must survive untouched in the working tree,
      // ready for its own crawler's later commit step to pick up.
      const status = execFileSync('git', ['status', '--short'], { cwd: repoDir, encoding: 'utf-8' });
      expect(status).toContain('b.json');
      expect(readFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), 'utf-8')).toContain('b1');

      // Pushed successfully; origin/main reflects the scoped commit.
      const originLog = execFileSync(
        'git',
        ['log', '-1', '--format=%s', 'origin/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      );
      expect(originLog.trim()).toBe('test commit');

      // Regression (review of the isolated path): local refs must NOT be
      // fast-forwarded after the push. Advancing refs/heads/main would shift
      // the 3-way merge base for LATER siblings of the same run, making a
      // mid-run remote change to their files look base-identical — skipping
      // the merge and silently reverting it with the stale worktree copy.
      const localMain = execFileSync(
        'git',
        ['rev-parse', 'refs/heads/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      ).trim();
      const pushedSha = execFileSync(
        'git',
        ['rev-parse', 'origin/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      ).trim();
      expect(localMain).not.toBe(pushedSha);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('stages the invoking crawler\'s expired shards (`<key>.shard-NNN.json`), not a sibling\'s', () => {
    // scripts/lib/expired-slice-store.mjs: once a crawler's expired monolith
    // is past the shard target, its new archive rows land in
    // `<key>.shard-NNN.json`. A scope limited to `<key>.json` would leave them
    // out of the crawler's own commit.
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));
    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs/expired/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/ab.json'), '[]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      const expiredAt = new Date().toISOString();
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      writeFileSync(
        join(repoDir, 'data/jobs/expired/by-crawler/a.shard-001.json'),
        `${JSON.stringify([{ slug: 'a-old', title: 'A old', expiredAt }], null, 2)}\n`,
      );
      // A sibling whose key shares the prefix must not be swept in.
      writeFileSync(
        join(repoDir, 'data/jobs/expired/by-crawler/ab.shard-001.json'),
        `${JSON.stringify([{ slug: 'ab-old', title: 'AB old', expiredAt }], null, 2)}\n`,
      );

      execFileSync(
        BASH_BIN,
        [SCRIPT_PATH, '--slice-only', 'test commit'],
        {
          cwd: repoDir,
          env: {
            ...process.env,
            JOBS_SLICE_FILE: 'data/jobs/by-crawler/a.json',
            SKIP_AI_TRANSLATION: '1',
            SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
            GH_TOKEN: '',
            GITHUB_TOKEN: '',
            GITHUB_RUN_ID: '',
            GITHUB_REPOSITORY: '',
            GITHUB_OUTPUT: '',
          },
        },
      );

      const committedFiles = execFileSync(
        'git',
        ['show', '--name-only', '--format=', 'origin/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      ).split('\n').filter(Boolean).sort();
      expect(committedFiles).toEqual([
        'data/jobs/by-crawler/a.json',
        'data/jobs/expired/by-crawler/a.shard-001.json',
      ]);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('does not publish the shared AI cache from a crawler-owned slice commit', () => {
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));

    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, '.cache'), { recursive: true });
      writeFileSync(join(repoDir, '.gitignore'), '.cache/\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      writeFileSync(join(repoDir, '.cache/jobs-ai-cache.json'), '{"entries":[]}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      writeFileSync(join(repoDir, '.cache/jobs-ai-cache.json'), '{"entries":[{"key":"a","touchedAt":1}]}\n');

      execFileSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'slice without shared cache'], {
        cwd: repoDir,
        env: {
          ...process.env,
          JOBS_SLICE_FILE: 'data/jobs/by-crawler/a.json',
          SKIP_AI_TRANSLATION: '1',
          SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
          GH_TOKEN: '',
          GITHUB_TOKEN: '',
          GITHUB_RUN_ID: '',
          GITHUB_REPOSITORY: '',
          GITHUB_OUTPUT: '',
        },
      });

      const committedFiles = execFileSync(
        'git',
        ['show', '--stat', '--format=', 'origin/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      );
      expect(committedFiles).toContain('a.json');
      expect(committedFiles).not.toContain('jobs-ai-cache.json');
      expect(readFileSync(join(repoDir, '.cache/jobs-ai-cache.json'), 'utf-8')).toContain('"touchedAt":1');
      expect(execFileSync('git', ['status', '--short', '--untracked-files=all'], { cwd: repoDir, encoding: 'utf-8' })).not.toContain('.cache/jobs-ai-cache.json');
      expect(() => execFileSync('git', ['check-ignore', '--no-index', '--', '.cache/jobs-ai-cache.json'], { cwd: repoDir })).not.toThrow();
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('does not publish a runtime-only per-company translation cache from a slice commit', () => {
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));

    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      mkdirSync(join(repoDir, 'data/translation-cache'), { recursive: true });
      writeFileSync(join(repoDir, 'data/translation-cache/a.json'), '{"cache":"runtime"}\n');

      execFileSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'slice with runtime cache'], {
        cwd: repoDir,
        env: {
          ...process.env,
          JOBS_SLICE_FILE: 'data/jobs/by-crawler/a.json',
          SKIP_AI_TRANSLATION: '1',
          SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
          GH_TOKEN: '',
          GITHUB_TOKEN: '',
          GITHUB_RUN_ID: '',
          GITHUB_REPOSITORY: '',
          GITHUB_OUTPUT: '',
        },
      });

      const committedFiles = execFileSync(
        'git',
        ['show', '--stat', '--format=', 'origin/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      );
      expect(committedFiles).toContain('a.json');
      expect(committedFiles).not.toContain('translation-cache');
      expect(() => execFileSync(
        'git',
        ['cat-file', '-e', 'origin/main:data/translation-cache/a.json'],
        { cwd: repoDir, stdio: 'pipe' },
      )).toThrow();
      expect(execFileSync('git', ['status', '--short'], { cwd: repoDir, encoding: 'utf-8' }))
        .toContain('?? data/translation-cache/');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('falls back to directory-wide staging when JOBS_SLICE_FILE is unset (e.g. translate-pending.yml)', () => {
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));

    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      // Legacy fallback stages whole directories (`git add data/jobs/expired/
      // by-crawler/`), which only works if the directory already exists on
      // disk — true in the real repo (tracked, populated by other crawlers)
      // even when this specific fixture doesn't need those files itself.
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs/expired/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/translation-cache'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/expired/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/translation-cache/.gitkeep'), '');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), '[{"id":"b1"}]\n');

      execFileSync(
        BASH_BIN,
        [SCRIPT_PATH, '--slice-only', 'test commit'],
        {
          cwd: repoDir,
          env: {
            ...process.env,
            JOBS_SLICE_FILE: '',
            SKIP_AI_TRANSLATION: '1',
            SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
            GH_TOKEN: '',
            GITHUB_TOKEN: '',
            GITHUB_RUN_ID: '',
            GITHUB_REPOSITORY: '',
            GITHUB_OUTPUT: '',
          },
        },
      );

      // Assert on the PUSHED commit (origin/main), not local HEAD: the
      // grouped-isolated path deliberately never advances local refs (the
      // job's checkout must stay the 3-way merge base for later siblings),
      // so HEAD still points at the seed commit after a successful push.
      const committedFiles = execFileSync(
        'git',
        ['show', '--stat', '--format=', 'origin/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      );
      expect(committedFiles).toContain('a.json');
      expect(committedFiles).toContain('b.json');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('preserves an unregistered retirement while allowing a registered base-absent create', () => {
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));
    const concurrentDir = mkdtempSync(join(tmpdir(), 'git-commit-data-concurrent-'));
    const postRetirementDir = mkdtempSync(join(tmpdir(), 'git-commit-data-post-retirement-'));

    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs/expired/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/translation-cache'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/active.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/retired.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/expired/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/translation-cache/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/translation-cache/retired.json'), '{}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      // The sequential writer keeps running on this checkout and modifies both
      // slices. Meanwhile another actor retires one of them on origin/main.
      execFileSync('git', ['clone', '-q', originDir, concurrentDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: concurrentDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: concurrentDir });
      execFileSync('git', ['rm', '-q', 'data/jobs/by-crawler/retired.json'], { cwd: concurrentDir });
      execFileSync('git', ['rm', '-q', 'data/translation-cache/retired.json'], { cwd: concurrentDir });
      execFileSync('git', ['commit', '-q', '-m', 'retire slice'], { cwd: concurrentDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: concurrentDir });

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/active.json'), '[{"id":"active-1"}]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/retired.json'), '[{"id":"stale-1"}]\n');
      writeFileSync(join(repoDir, NEW_REGISTERED_SLICE_PATH), '[{"id":"fresh-1"}]\n');
      // Make the new registered slice part of the fixture's pending diff even
      // if the developer or runner has a global Git exclude for crawler data.
      execFileSync('git', ['add', '-f', NEW_REGISTERED_SLICE_PATH], { cwd: repoDir });
      writeFileSync(join(repoDir, 'data/translation-cache/retired.json'), '{"stale":true}\n');

      execFileSync(
        BASH_BIN,
        [SCRIPT_PATH, '--slice-only', 'stale writer commit'],
        {
          cwd: repoDir,
          env: {
            ...process.env,
            JOBS_SLICE_FILE: '',
            SKIP_AI_TRANSLATION: '1',
            SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
            GH_TOKEN: '',
            GITHUB_TOKEN: '',
            GITHUB_RUN_ID: '',
            GITHUB_REPOSITORY: '',
            GITHUB_OUTPUT: '',
          },
        },
      );

      expect(readFileSync(join(repoDir, 'data/jobs/by-crawler/retired.json'), 'utf8'))
        .toContain('stale-1');
      expect(execFileSync(
        'git',
        ['show', 'origin/main:data/jobs/by-crawler/active.json'],
        { cwd: repoDir, encoding: 'utf8' },
      )).toContain('active-1');
      expect(execFileSync(
        'git',
        ['show', `origin/main:${NEW_REGISTERED_SLICE_PATH}`],
        { cwd: repoDir, encoding: 'utf8' },
      )).toContain('fresh-1');
      expect(() => execFileSync(
        'git',
        ['cat-file', '-e', 'origin/main:data/jobs/by-crawler/retired.json'],
        { cwd: repoDir, stdio: 'pipe' },
      )).toThrow();
      // Translation-cache files are runtime-only now, so the sequential
      // writer no longer republishes a local cache file after its remote
      // retirement. The job-slice retirement guard remains unchanged.
      expect(() => execFileSync(
        'git',
        ['cat-file', '-e', 'origin/main:data/translation-cache/retired.json'],
        { cwd: repoDir, stdio: 'pipe' },
      )).toThrow();

      // A writer starting only after retirement has no base blob. Registry
      // absence must still distinguish the retired path from a genuine new,
      // registered crawler slice.
      execFileSync('git', ['clone', '-q', originDir, postRetirementDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: postRetirementDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: postRetirementDir });
      writeFileSync(
        join(postRetirementDir, 'data/jobs/by-crawler/retired.json'),
        '[{"id":"post-retirement-resurrection"}]\n',
      );
      execFileSync(
        BASH_BIN,
        [SCRIPT_PATH, '--slice-only', 'post-retirement writer'],
        {
          cwd: postRetirementDir,
          env: {
            ...process.env,
            JOBS_SLICE_FILE: '',
            SKIP_AI_TRANSLATION: '1',
            SLUG_HISTORY_SUMMARY_FILE: join(postRetirementDir, 'no-such-slug-history-summary.txt'),
            GH_TOKEN: '',
            GITHUB_TOKEN: '',
            GITHUB_RUN_ID: '',
            GITHUB_REPOSITORY: '',
            GITHUB_OUTPUT: '',
          },
        },
      );
      expect(() => execFileSync(
        'git',
        ['cat-file', '-e', 'origin/main:data/jobs/by-crawler/retired.json'],
        { cwd: postRetirementDir, stdio: 'pipe' },
      )).toThrow();
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(concurrentDir, { recursive: true, force: true });
      rmSync(postRetirementDir, { recursive: true, force: true });
    }
  });

  it('treats an unregistered path with no prior history as a first-run create, not a retirement', () => {
    // Regression for issue #7221: a fresh CI checkout always starts from the
    // current origin/main tree, so an absent `base_blob` alone cannot tell a
    // genuinely brand-new (not-yet-registered) slice apart from one that was
    // already retired before this checkout existed — both look identical at
    // the tree level. Only reachable git history disambiguates them.
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));
    const shallowDir = mkdtempSync(join(tmpdir(), 'git-commit-data-shallow-'));
    const ghBinDir = installHistoryApiStub();
    const NEW_UNREGISTERED_SLICE_PATH = 'data/jobs/by-crawler/unregistered-new.json';

    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs/expired/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/translation-cache'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/active.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/expired/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/translation-cache/.gitkeep'), '');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      execFileSync('git', ['clone', '-q', '--depth', '1', `file://${originDir}`, shallowDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: shallowDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: shallowDir });
      expect(execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: shallowDir, encoding: 'utf8' }).trim())
        .toBe('true');

      // NEW_UNREGISTERED_SLICE_PATH never appears in the seed commit, so it
      // has no base_blob AND no reachable history — a genuine first-run
      // create for a crawler the roster doesn't know about yet.
      writeFileSync(
        join(shallowDir, NEW_UNREGISTERED_SLICE_PATH),
        '[{"id":"unregistered-new-1"}]\n',
      );

      execFileSync(
        BASH_BIN,
        [SCRIPT_PATH, '--slice-only', 'unregistered first-run create'],
        {
          cwd: shallowDir,
          env: {
            ...process.env,
            JOBS_SLICE_FILE: '',
            SKIP_AI_TRANSLATION: '1',
            SLUG_HISTORY_SUMMARY_FILE: join(shallowDir, 'no-such-slug-history-summary.txt'),
            GH_TOKEN: 'test-token',
            GITHUB_TOKEN: '',
            GITHUB_RUN_ID: '',
            GITHUB_REPOSITORY: '',
            GITHUB_OUTPUT: '',
            GH_REPO: 'owner/repo',
            GH_HISTORY_LOOKUP_RESULT: '0',
            GH_HISTORY_LOOKUP_EXIT: '0',
            PATH: `${ghBinDir}:${process.env.PATH ?? ''}`,
          },
        },
      );

      expect(execFileSync(
        'git',
        ['show', `origin/main:${NEW_UNREGISTERED_SLICE_PATH}`],
        { cwd: shallowDir, encoding: 'utf8' },
      )).toContain('unregistered-new-1');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(shallowDir, { recursive: true, force: true });
      rmSync(ghBinDir, { recursive: true, force: true });
    }
  });

  it('preserves a retirement older than the checkout\'s shallow depth instead of resurrecting it', () => {
    // Regression for the #7221 review follow-up: crawler-group workflows
    // checkout with `fetch-depth: 50`, so `git log` on that checkout only
    // sees the last 50 reachable commits and silently returns empty beyond
    // that boundary — indistinguishable from a path that never existed. A
    // shallow clone here reproduces that truncation with a depth of 1
    // instead of 50 so the test doesn't need 50+ filler commits.
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));
    const shallowDir = mkdtempSync(join(tmpdir(), 'git-commit-data-shallow-'));
    const ghBinDir = installHistoryApiStub();
    const UNREGISTERED_RETIRED_PATH = 'data/jobs/by-crawler/shallow-retired.json';

    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs/expired/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/translation-cache'), { recursive: true });
      writeFileSync(join(repoDir, UNREGISTERED_RETIRED_PATH), '[{"id":"shallow-retired-1"}]\n');
      // Kept alongside the retired slice so `data/jobs/by-crawler/` still
      // exists in the shallow checkout after retirement — git doesn't track
      // empty directories, and this test needs the dir present to write the
      // (would-be) resurrection attempt into it below.
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/keep.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/expired/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/translation-cache/.gitkeep'), '');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed with unregistered slice'], { cwd: repoDir });

      execFileSync('git', ['rm', '-q', UNREGISTERED_RETIRED_PATH], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'retire unregistered slice'], { cwd: repoDir });

      // Filler commits push the retirement commit outside a --depth 1 clone.
      writeFileSync(join(repoDir, 'data/translation-cache/filler.json'), '{}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'filler after retirement'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      execFileSync('git', ['clone', '-q', '--depth', '1', `file://${originDir}`, shallowDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: shallowDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: shallowDir });
      expect(execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: shallowDir, encoding: 'utf8' }).trim())
        .toBe('true');
      const capturedRemoteSha = execFileSync(
        'git',
        ['rev-parse', 'origin/main'],
        { cwd: shallowDir, encoding: 'utf8' },
      ).trim();
      expect(execFileSync(
        'git',
        ['log', '-1', '--format=%H', '--', UNREGISTERED_RETIRED_PATH],
        { cwd: shallowDir, encoding: 'utf8' },
      ).trim()).toBe('');

      writeFileSync(
        join(shallowDir, UNREGISTERED_RETIRED_PATH),
        '[{"id":"shallow-post-retirement-resurrection"}]\n',
      );
      execFileSync(
        BASH_BIN,
        [SCRIPT_PATH, '--slice-only', 'shallow-checkout writer'],
        {
          cwd: shallowDir,
          env: {
            ...process.env,
            JOBS_SLICE_FILE: '',
            SKIP_AI_TRANSLATION: '1',
            SLUG_HISTORY_SUMMARY_FILE: join(shallowDir, 'no-such-slug-history-summary.txt'),
            GH_TOKEN: 'test-token',
            GITHUB_TOKEN: '',
            GITHUB_RUN_ID: '',
            GITHUB_REPOSITORY: '',
            GITHUB_OUTPUT: '',
            GH_REPO: 'owner/repo',
            GH_HISTORY_LOOKUP_EXPECTED_SHA: capturedRemoteSha,
            GH_HISTORY_LOOKUP_RESULT: '1',
            GH_HISTORY_LOOKUP_EXIT: '0',
            PATH: `${ghBinDir}:${process.env.PATH ?? ''}`,
          },
        },
      );

      expect(() => execFileSync(
        'git',
        ['cat-file', '-e', `origin/main:${UNREGISTERED_RETIRED_PATH}`],
        { cwd: shallowDir, stdio: 'pipe' },
      )).toThrow();
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(shallowDir, { recursive: true, force: true });
      rmSync(ghBinDir, { recursive: true, force: true });
    }
  });

  it('fails closed when the shallow-history API proof is unavailable', () => {
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));
    const shallowDir = mkdtempSync(join(tmpdir(), 'git-commit-data-shallow-'));
    const ghBinDir = installHistoryApiStub();
    const RETIRED_PATH = 'data/jobs/by-crawler/api-unavailable-retired.json';

    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs/expired/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/translation-cache'), { recursive: true });
      writeFileSync(join(repoDir, RETIRED_PATH), '[{"id":"api-unavailable-retired-1"}]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/keep.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/expired/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/translation-cache/.gitkeep'), '');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed with unregistered slice'], { cwd: repoDir });
      execFileSync('git', ['rm', '-q', RETIRED_PATH], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'retire unregistered slice'], { cwd: repoDir });
      writeFileSync(join(repoDir, 'data/translation-cache/filler.json'), '{}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'filler after retirement'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      execFileSync('git', ['clone', '-q', '--depth', '1', `file://${originDir}`, shallowDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: shallowDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: shallowDir });
      writeFileSync(join(shallowDir, RETIRED_PATH), '[{"id":"must-not-resurrect"}]\n');

      let output = '';
      try {
        execFileSync(
          BASH_BIN,
          [SCRIPT_PATH, '--slice-only', 'unavailable history proof'],
          {
            cwd: shallowDir,
            env: {
              ...process.env,
              JOBS_SLICE_FILE: '',
              SKIP_AI_TRANSLATION: '1',
              SLUG_HISTORY_SUMMARY_FILE: join(shallowDir, 'no-such-slug-history-summary.txt'),
              GH_TOKEN: 'test-token',
              GITHUB_TOKEN: '',
              GITHUB_RUN_ID: '',
              GITHUB_REPOSITORY: '',
              GITHUB_OUTPUT: '',
              GH_REPO: 'owner/repo',
              GH_HISTORY_LOOKUP_RESULT: '0',
              GH_HISTORY_LOOKUP_EXIT: '1',
              PATH: `${ghBinDir}:${process.env.PATH ?? ''}`,
            },
            stdio: 'pipe',
          },
        );
      } catch (error) {
        const failure = error as { stdout?: Buffer; stderr?: Buffer };
        output = `${failure.stdout?.toString() ?? ''}${failure.stderr?.toString() ?? ''}`;
      }

      expect(output).toContain('GitHub history lookup failed');
      expect(() => execFileSync(
        'git',
        ['cat-file', '-e', `origin/main:${RETIRED_PATH}`],
        { cwd: shallowDir, stdio: 'pipe' },
      )).toThrow();

      let malformedOutput = '';
      try {
        execFileSync(
          BASH_BIN,
          [SCRIPT_PATH, '--slice-only', 'malformed history proof'],
          {
            cwd: shallowDir,
            env: {
              ...process.env,
              JOBS_SLICE_FILE: '',
              SKIP_AI_TRANSLATION: '1',
              SLUG_HISTORY_SUMMARY_FILE: join(shallowDir, 'no-such-slug-history-summary.txt'),
              GH_TOKEN: 'test-token',
              GITHUB_TOKEN: '',
              GITHUB_RUN_ID: '',
              GITHUB_REPOSITORY: '',
              GITHUB_OUTPUT: '',
              GH_REPO: 'owner/repo',
              GH_HISTORY_LOOKUP_RESULT: '{"message":"upstream"}',
              GH_HISTORY_LOOKUP_EXIT: '0',
              PATH: `${ghBinDir}:${process.env.PATH ?? ''}`,
            },
            stdio: 'pipe',
          },
        );
      } catch (error) {
        const failure = error as { stdout?: Buffer; stderr?: Buffer };
        malformedOutput = `${failure.stdout?.toString() ?? ''}${failure.stderr?.toString() ?? ''}`;
      }
      expect(malformedOutput).toContain('invalid result');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(shallowDir, { recursive: true, force: true });
      rmSync(ghBinDir, { recursive: true, force: true });
    }
  });

  it('skips only the affected slice on a roster validation error or a genuine retirement mismatch, letting the rest of the sequential batch commit (issue #7222)', () => {
    // Regression for issue #7222: before this fix, a roster validation
    // failure (exit 2, e.g. corrupt/unreadable roster) or a registered slice
    // disappearing upstream both hit `return 1` inside the per-file loop,
    // which propagates out of commit_isolated_from_worktree and aborts the
    // ENTIRE commit for the run — every other pending file, not just the one
    // slice that triggered the roster check. The fix scopes the fail-closed
    // behavior to that single slice (`continue`), so an unrelated pending
    // file in the same sequential batch still commits.
    const originDir = mkdtempSync(join(tmpdir(), 'git-commit-data-origin-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'git-commit-data-repo-'));
    const concurrentDir = mkdtempSync(join(tmpdir(), 'git-commit-data-concurrent-'));
    const COMPANION_PATH = 'data/jobs-crawler-summaries/by-crawler/companion.json';

    try {
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
      execFileSync('git', ['clone', '-q', originDir, repoDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });

      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs/expired/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, REGISTERED_SLICE_PATH), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/expired/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, 'data/jobs-crawler-summaries/by-crawler/.gitkeep'), '');
      writeFileSync(join(repoDir, COMPANION_PATH), '{}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      execFileSync('git', ['clone', '-q', originDir, concurrentDir]);
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: concurrentDir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: concurrentDir });
      execFileSync('git', ['rm', '-q', REGISTERED_SLICE_PATH], { cwd: concurrentDir });
      execFileSync('git', ['commit', '-q', '-m', 'accidental remote deletion'], { cwd: concurrentDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: concurrentDir });

      // Two pending files in the same sequential batch: the registered slice
      // (whose registry lookup will fail/mismatch below) and an unrelated
      // companion file that doesn't go through the registry check at all.
      writeFileSync(
        join(repoDir, REGISTERED_SLICE_PATH),
        `[{"id":"${REGISTERED_SLICE_FILE}-updated"}]\n`,
      );
      writeFileSync(join(repoDir, COMPANION_PATH), '{"updated":true}\n');

      const malformedRosterPath = join(repoDir, 'malformed-crawler-roster.json');
      writeFileSync(malformedRosterPath, JSON.stringify({ primarySlices: {} }));
      for (const invalidRosterPath of [join(repoDir, 'missing-crawler-roster.json'), malformedRosterPath]) {
        let output = '';
        try {
          execFileSync(
            BASH_BIN,
            [SCRIPT_PATH, '--slice-only', 'invalid roster writer'],
            {
              cwd: repoDir,
              env: {
                ...process.env,
                CRAWLER_GENERATION_ROSTER_FILE: invalidRosterPath,
                JOBS_SLICE_FILE: '',
                SKIP_AI_TRANSLATION: '1',
                SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
                GH_TOKEN: '',
                GITHUB_TOKEN: '',
                GITHUB_RUN_ID: '',
                GITHUB_REPOSITORY: '',
                GITHUB_OUTPUT: '',
              },
              stdio: 'pipe',
            },
          );
        } catch (error) {
          const failure = error as { stdout?: Buffer; stderr?: Buffer };
          output = `${failure.stdout?.toString() ?? ''}${failure.stderr?.toString() ?? ''}`;
          throw new Error(`expected no throw with an invalid roster, got: ${output}`);
        }

        // The affected slice is skipped (roster couldn't be validated), but
        // the rest of the batch — the companion file — still commits.
        expect(execFileSync(
          'git',
          ['show', `origin/main:${COMPANION_PATH}`],
          { cwd: repoDir, encoding: 'utf8' },
        )).toContain('updated');
        expect(() => execFileSync(
          'git',
          ['cat-file', '-e', `origin/main:${REGISTERED_SLICE_PATH}`],
          { cwd: repoDir, stdio: 'pipe' },
        )).toThrow();
        // Local working copy of the skipped slice is left untouched for a
        // later run to retry, not silently discarded.
        expect(readFileSync(join(repoDir, REGISTERED_SLICE_PATH), 'utf8')).toContain('updated');

        // Reset the companion file back to a pending local change for the
        // next iteration/scenario below.
        writeFileSync(join(repoDir, COMPANION_PATH), '{"updated":true}\n');
      }

      // Valid roster this time: the registered slice genuinely disappeared
      // upstream (concurrent deletion above) while still listed in the
      // roster — a real retirement mismatch, not a validation error.
      execFileSync(
        BASH_BIN,
        [SCRIPT_PATH, '--slice-only', 'registered slice writer'],
        {
          cwd: repoDir,
          env: {
            ...process.env,
            JOBS_SLICE_FILE: '',
            SKIP_AI_TRANSLATION: '1',
            SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
            GH_TOKEN: '',
            GITHUB_TOKEN: '',
            GITHUB_RUN_ID: '',
            GITHUB_REPOSITORY: '',
            GITHUB_OUTPUT: '',
          },
        },
      );

      expect(execFileSync(
        'git',
        ['show', `origin/main:${COMPANION_PATH}`],
        { cwd: repoDir, encoding: 'utf8' },
      )).toContain('updated');
      expect(() => execFileSync(
        'git',
        ['cat-file', '-e', `origin/main:${REGISTERED_SLICE_PATH}`],
        { cwd: repoDir, stdio: 'pipe' },
      )).toThrow();
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(concurrentDir, { recursive: true, force: true });
    }
  });
});
