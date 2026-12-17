// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadGroupPlan, runGroup, STEP } from '../scripts/ci/crawler-group-launcher.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT_PATH = resolve(ROOT, 'scripts/lib/git-commit-data.sh');
const GENERATION_TOKEN = '9001-2';

function sha256(raw: string) {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

// The script uses `declare -A` (associative arrays), requiring bash 4+.
const BASH_BIN = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash'].find(existsSync) ?? 'bash';

function initClonePair() {
  const originDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-origin-'));
  const repoDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-repo-'));
  execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
  execFileSync('git', ['clone', '-q', originDir, repoDir]);
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
  return { originDir, repoDir };
}

function runScript(
  repoDir: string,
  sliceFile: string,
  githubOutput = '',
  extraEnv: Record<string, string> = {},
) {
  execFileSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'test commit'], {
    cwd: repoDir,
    env: {
      ...process.env,
      JOBS_SLICE_FILE: sliceFile,
      SKIP_AI_TRANSLATION: '1',
      SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      GITHUB_RUN_ID: '',
      GITHUB_REPOSITORY: '',
      GITHUB_OUTPUT: githubOutput,
      ...extraEnv,
    },
  });
}

function runEmbeddedMerge(base: unknown, remote: unknown, local: unknown) {
  const source = readFileSync(SCRIPT_PATH, 'utf8');
  const marker = String.raw`node - "$base_file" "$remote_file" "$local_file" "$out_file" "$key_field" "$label" <<'NODE'`;
  const markerStart = source.indexOf(marker);
  if (markerStart < 0) throw new Error('merge_json_3way heredoc not found');
  const bodyStart = markerStart + marker.length;
  const bodyEnd = source.indexOf('\nNODE', bodyStart);
  if (bodyEnd < 0) throw new Error('merge_json_3way heredoc terminator not found');

  const mergeDir = mkdtempSync(join(tmpdir(), 'gcd-embedded-merge-'));
  const basePath = join(mergeDir, 'base.json');
  const remotePath = join(mergeDir, 'remote.json');
  const localPath = join(mergeDir, 'local.json');
  const outputPath = join(mergeDir, 'merged.json');
  try {
    writeFileSync(basePath, `${JSON.stringify(base)}\n`);
    writeFileSync(remotePath, `${JSON.stringify(remote)}\n`);
    writeFileSync(localPath, `${JSON.stringify(local)}\n`);
    const result = spawnSync(
      process.execPath,
      ['-', basePath, remotePath, localPath, outputPath, 'url', 'embedded merge fixture'],
      { input: source.slice(bodyStart, bodyEnd).replace(/^\n/, ''), encoding: 'utf8' },
    );
    if (result.status !== 0) throw new Error(`${result.stdout}\n${result.stderr}`);
    return JSON.parse(readFileSync(outputPath, 'utf8'));
  } finally {
    rmSync(mergeDir, { recursive: true, force: true });
  }
}

function groupEnv(
  repoDir: string,
  runnerTemp: string,
  crawlerId = '',
  generationToken = GENERATION_TOKEN,
) {
  return {
    ...process.env,
    CRAWLER_GROUP_COMMIT_DIR: 'crawler-generation/commit-batch',
    CRAWLER_GENERATION_RECEIPT_DIR: 'crawler-generation/receipts',
    CRAWLER_GENERATION_TOKEN: generationToken,
    RUNNER_TEMP: runnerTemp,
    ...(crawlerId ? { JOBS_HOUSEKEEPING_SCOPE: crawlerId } : {}),
    SKIP_AI_TRANSLATION: '1',
    SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    GITHUB_RUN_ID: '',
    GITHUB_REPOSITORY: '',
    GITHUB_OUTPUT: '',
  };
}

function deferGroupCommit(
  repoDir: string,
  runnerTemp: string,
  crawlerId: string,
  extraPaths: string[] = [],
  generationToken = GENERATION_TOKEN,
  envOverrides: Record<string, string> = {},
) {
  return spawnSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', `update ${crawlerId}`, ...extraPaths], {
    cwd: repoDir,
    encoding: 'utf8',
    env: {
      ...groupEnv(repoDir, runnerTemp, crawlerId, generationToken),
      ...envOverrides,
      CRAWLER_GROUP_DEFER_COMMIT: '1',
      JOBS_SLICE_FILE: `data/jobs/by-crawler/${crawlerId}.json`,
    },
  });
}

function commitGroup(repoDir: string, runnerTemp: string, envOverrides: Record<string, string> = {}) {
  return spawnSync(BASH_BIN, [SCRIPT_PATH, '--group-batch', 'batch update'], {
    cwd: repoDir,
    encoding: 'utf8',
    env: { ...groupEnv(repoDir, runnerTemp), ...envOverrides },
  });
}

function repairGroupReceipts(repoDir: string, runnerTemp: string, envOverrides: Record<string, string> = {}) {
  return spawnSync(BASH_BIN, [SCRIPT_PATH, '--group-receipt-repair', 'repair receipts'], {
    cwd: repoDir,
    encoding: 'utf8',
    env: { ...groupEnv(repoDir, runnerTemp), ...envOverrides },
  });
}

// Regression coverage for the post-#3701 shared-workspace commit-loss class:
// crawler-group workflows run ~25 sibling crawlers as concurrent background
// steps against ONE checkout. The legacy commit path (stash --include-untracked
// → rebase → pop → drop) swept every sibling's not-yet-committed dirty file
// into the stash whenever origin/main had moved; on a pop conflict it restored
// only the invoking crawler's own files and DROPPED the rest — silently
// reverting sibling slices to HEAD (confirmed live: commit d2a7e49e
// "Auto-update EMS-Chemie" contained only a sibling's adapter while EMS's own
// freshly-crawled slice had been wiped; its summary stayed frozen at the
// 2026-07-06 earlyExit). The grouped-isolated path must never mutate the
// shared worktree/index at all: it builds the commit via a private temp index
// on top of the freshly fetched origin/main and pushes the sha directly.
describe('git-commit-data.sh grouped-isolated commit path (shared workspace)', () => {
  it('rechecks remote crawler ownership before publishing a stale second claim', () => {
    const { originDir, repoDir } = initClonePair();
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      const emptySlice = (crawlerKey: string) => JSON.stringify({ crawlerKey, jobs: [] }, null, 2) + '\n';
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), emptySlice('a'));
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), emptySlice('b'));
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      const url = 'https://jobs.example.test/offene-stellen/cross-workflow-race';
      writeFileSync(
        join(repoDir, 'data/jobs/by-crawler/b.json'),
        JSON.stringify({ crawlerKey: 'b', jobs: [{ url }] }, null, 2) + '\n',
      );
      writeFileSync(
        join(repoDir, 'data/jobs/by-crawler/a.json'),
        JSON.stringify({ crawlerKey: 'a', jobs: [{ url }] }, null, 2) + '\n',
      );

      // Both writers started from the seed checkout. The first writer claims
      // the URL; the second one must rebuild its private tree from the now
      // current remote ownership snapshot and become a no-op.
      runScript(repoDir, 'data/jobs/by-crawler/b.json');
      runScript(repoDir, 'data/jobs/by-crawler/a.json');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const publishedA = JSON.parse(execFileSync(
        'git', ['show', 'origin/main:data/jobs/by-crawler/a.json'], { cwd: repoDir, encoding: 'utf8' },
      ));
      const publishedB = JSON.parse(execFileSync(
        'git', ['show', 'origin/main:data/jobs/by-crawler/b.json'], { cwd: repoDir, encoding: 'utf8' },
      ));
      expect(publishedA.jobs).toEqual([]);
      expect(publishedB.jobs).toEqual([{ url }]);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['missing', '', /Missing CRAWLER_GENERATION_TOKEN/],
    // resolveCrawlerGenerationToken rejects malformed explicit input before the
    // receipt can build a descriptor, so both cases are the same shared
    // precondition failure at the CLI boundary.
    ['malformed', 'not-a-generation-token', /Missing CRAWLER_GENERATION_TOKEN/],
  ])('fails closed on a %s generation token before persisting a descriptor', (_label, token, error) => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-token-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"old"}]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
      const remoteHead = execFileSync(
        'git',
        ['ls-remote', 'origin', 'refs/heads/main'],
        { cwd: repoDir, encoding: 'utf8' },
      ).trim();

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"new"}]\n');
      const deferred = deferGroupCommit(repoDir, runnerTemp, 'a', [], token);
      // 43, not 1: GROUP_SHARED_PRECONDITION. The token is an input of the
      // SHARED job env, so every crawler in the group fails identically on it
      // in the same run — measured 27/27 on corpus run 33585044260, which then
      // filed 27 separate `Crawler Failure: Run <slug>` issues for crawlers
      // that had all scraped fine (site #6857, #6953). The distinct code is
      // what lets the generated group workflows drop the per-crawler report
      // while keeping the step red. Fails closed exactly as before otherwise.
      expect(deferred.status).toBe(43);
      expect(`${deferred.stdout}${deferred.stderr}`).toMatch(error);
      expect(existsSync(join(
        runnerTemp,
        'crawler-generation',
        'commit-batch',
        'a.json',
      ))).toBe(false);
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim())
        .toBe(head);
      expect(execFileSync(
        'git',
        ['ls-remote', 'origin', 'refs/heads/main'],
        { cwd: repoDir, encoding: 'utf8' },
      ).trim()).toBe(remoteHead);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('normalizes a signal-killed receipt to GROUP_SHARED_PRECONDITION exit 43', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-signal-'));
    const shimDir = mkdtempSync(join(tmpdir(), 'gcd-node-shim-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"old"}]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"new"}]\n');
      // The receipt process is a child of the defer script. Killing only that
      // invocation reproduces Node's conventional 128+signal status without
      // importing the receipt module or touching any production data.
      writeFileSync(
        join(shimDir, 'node'),
        `#!/bin/bash
for arg in "$@"; do
  case "$arg" in
    */scripts/lib/crawler-generation-receipt.mjs)
      for receiptArg in "$@"; do
        if [ "$receiptArg" = "--defer-group-commit" ]; then
          kill -TERM "$$"
        fi
      done
      ;;
  esac
done
exec ${JSON.stringify(process.execPath)} "$@"
`,
      );
      chmodSync(join(shimDir, 'node'), 0o755);

      const deferred = deferGroupCommit(
        repoDir,
        runnerTemp,
        'a',
        [],
        GENERATION_TOKEN,
        { PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}` },
      );
      expect(deferred.status, `${deferred.stdout}${deferred.stderr}`).toBe(43);
      expect(`${deferred.stdout}${deferred.stderr}`).toContain('terminated by a signal');
      expect(existsSync(join(
        runnerTemp,
        'crawler-generation',
        'commit-batch',
        'a.json',
      ))).toBe(false);
    } finally {
      rmSync(shimDir, { recursive: true, force: true });
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it.each([
    [130, 43],
    [128, 128],
    [137, 137],
  ])('handles receipt exit %d with the expected normalized exit %d', (receiptExit, expectedExit) => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-exit-'));
    const shimDir = mkdtempSync(join(tmpdir(), 'gcd-node-shim-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"old"}]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"new"}]\n');
      writeFileSync(
        join(shimDir, 'node'),
        `#!/bin/bash
for arg in "$@"; do
  case "$arg" in
    */scripts/lib/crawler-generation-receipt.mjs)
      for receiptArg in "$@"; do
        if [ "$receiptArg" = "--defer-group-commit" ]; then
          exit ${receiptExit}
        fi
      done
      ;;
  esac
done
exec ${JSON.stringify(process.execPath)} "$@"
`,
      );
      chmodSync(join(shimDir, 'node'), 0o755);

      const deferred = deferGroupCommit(
        repoDir,
        runnerTemp,
        'a',
        [],
        GENERATION_TOKEN,
        { PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}` },
      );
      const output = `${deferred.stdout}${deferred.stderr}`;
      expect(deferred.status, output).toBe(expectedExit);
      expect(output).toContain('could not persist its commit descriptor');
      if (expectedExit === 43) {
        expect(output).toContain('terminated by a signal');
      } else {
        expect(output).not.toContain('terminated by a signal');
      }
      expect(existsSync(join(
        runnerTemp,
        'crawler-generation',
        'commit-batch',
        'a.json',
      ))).toBe(false);
    } finally {
      rmSync(shimDir, { recursive: true, force: true });
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('commits the deferred active+expired snapshots after a sibling rewrites the live paths', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs/expired/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/ipersonal.json'), '[{"id":"old-active"}]\n');
      writeFileSync(join(repoDir, 'data/jobs/expired/by-crawler/ipersonal.json'), '[{"id":"old-expired"}]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      const deferredActive = '[{"id":"schinznach","previousSlugs":["route-a"]},{"id":"st-moritz","previousSlugsByLocale":{"de":["route-b"]}}]\n';
      const deferredExpired = `${JSON.stringify(Array.from({ length: 110 }, (_, index) => ({ id: `expired-${index}` })))}\n`;
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/ipersonal.json'), deferredActive);
      writeFileSync(join(repoDir, 'data/jobs/expired/by-crawler/ipersonal.json'), deferredExpired);

      const deferred = deferGroupCommit(repoDir, runnerTemp, 'ipersonal');
      expect(deferred.status, `${deferred.stdout}${deferred.stderr}`).toBe(0);
      const descriptor = JSON.parse(readFileSync(
        join(runnerTemp, 'crawler-generation', 'commit-batch', 'ipersonal.json'),
        'utf8',
      ));
      expect(descriptor).toMatchObject({
        schemaVersion: 3,
        generationToken: GENERATION_TOKEN,
        crawlerId: 'ipersonal',
      });
      expect(descriptor.files).toEqual(expect.arrayContaining([
        expect.objectContaining({
          path: 'data/jobs/by-crawler/ipersonal.json',
          operation: 'modify',
          state: 'present',
          blobOid: expect.stringMatching(/^[a-f0-9]{40,64}$/),
          sha256: expect.stringMatching(/^sha256:/),
        }),
        expect.objectContaining({
          path: 'data/jobs/expired/by-crawler/ipersonal.json',
          operation: 'modify',
          state: 'present',
          sha256: expect.stringMatching(/^sha256:/),
        }),
      ]));

      // Reproduce the production ordering: after iPersonal deferred its 110
      // expired records, a sibling/global assembler rewrites both live paths
      // with a degraded view before the atomic batch starts.
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/ipersonal.json'), '[{"id":"degraded-active"}]\n');
      writeFileSync(
        join(repoDir, 'data/jobs/expired/by-crawler/ipersonal.json'),
        `${JSON.stringify(Array.from({ length: 98 }, (_, index) => ({ id: `degraded-${index}` })))}\n`,
      );

      const firstBatch = commitGroup(repoDir, runnerTemp);
      expect(firstBatch.status, `${firstBatch.stdout}${firstBatch.stderr}`).toBe(0);
      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const pushed = execFileSync('git', ['rev-parse', 'origin/main'], { cwd: repoDir, encoding: 'utf8' }).trim();
      expect(JSON.parse(execFileSync('git', ['show', `${pushed}:data/jobs/by-crawler/ipersonal.json`], {
        cwd: repoDir,
        encoding: 'utf8',
      }))).toEqual(JSON.parse(deferredActive));
      expect(JSON.parse(execFileSync('git', ['show', `${pushed}:data/jobs/expired/by-crawler/ipersonal.json`], {
        cwd: repoDir,
        encoding: 'utf8',
      }))).toEqual(JSON.parse(deferredExpired));
      expect(readFileSync(join(repoDir, 'data/jobs/by-crawler/ipersonal.json'), 'utf8')).toContain('degraded-active');

      const secondBatch = commitGroup(repoDir, runnerTemp);
      expect(secondBatch.status, `${secondBatch.stdout}${secondBatch.stderr}`).toBe(0);
      expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
        cwd: repoDir,
        encoding: 'utf8',
      }).split(/\s+/)[0]).toBe(pushed);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('fails closed before any commit when a descriptor is tampered or missing', () => {
    for (const failure of ['tampered', 'missing'] as const) {
      const { originDir, repoDir } = initClonePair();
      const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
      try {
        mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
        for (const crawlerId of ['a', 'b']) {
          writeFileSync(join(repoDir, `data/jobs/by-crawler/${crawlerId}.json`), '[]\n');
        }
        execFileSync('git', ['add', '.'], { cwd: repoDir });
        execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
        execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
        const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
        writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
        writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), '[{"id":"b1"}]\n');
        expect(deferGroupCommit(repoDir, runnerTemp, 'a').status).toBe(0);
        expect(deferGroupCommit(repoDir, runnerTemp, 'b').status).toBe(0);

        const descriptorPath = join(runnerTemp, 'crawler-generation', 'commit-batch', 'b.json');
        if (failure === 'tampered') {
          const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
          descriptor.commitMessage = 'tampered attribution';
          writeFileSync(descriptorPath, JSON.stringify(descriptor));
        } else {
          rmSync(descriptorPath);
        }

        const batch = commitGroup(repoDir, runnerTemp);
        expect(batch.status, `${failure}: ${batch.stdout}${batch.stderr}`).toBe(1);
        expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
          cwd: repoDir,
          encoding: 'utf8',
        }).split(/\s+/)[0]).toBe(base);
      } finally {
        rmSync(originDir, { recursive: true, force: true });
        rmSync(repoDir, { recursive: true, force: true });
        rmSync(runnerTemp, { recursive: true, force: true });
      }
    }
  });

  it('fails closed when a descriptor snapshot blob is missing', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"snapshot-only-content"}]\n');
      expect(deferGroupCommit(repoDir, runnerTemp, 'a').status).toBe(0);
      const descriptor = JSON.parse(readFileSync(
        join(runnerTemp, 'crawler-generation', 'commit-batch', 'a.json'),
        'utf8',
      ));
      const snapshot = descriptor.files.find(({ path: filePath }: { path: string }) => (
        filePath === 'data/jobs/by-crawler/a.json'
      ));
      rmSync(join(repoDir, '.git', 'objects', snapshot.blobOid.slice(0, 2), snapshot.blobOid.slice(2)));

      const batch = commitGroup(repoDir, runnerTemp);
      expect(batch.status, `${batch.stdout}${batch.stderr}`).toBe(1);
      expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
        cwd: repoDir,
        encoding: 'utf8',
      }).split(/\s+/)[0]).toBe(base);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('rejects same-path sibling descriptors deterministically', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/shared'), { recursive: true });
      for (const crawlerId of ['a', 'b']) {
        writeFileSync(join(repoDir, `data/jobs/by-crawler/${crawlerId}.json`), '[]\n');
      }
      writeFileSync(join(repoDir, 'data/shared/ownership.json'), '{}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
      writeFileSync(join(repoDir, 'data/shared/ownership.json'), '{"writer":"both"}\n');
      expect(deferGroupCommit(repoDir, runnerTemp, 'a', ['data/shared/ownership.json']).status).toBe(0);
      expect(deferGroupCommit(repoDir, runnerTemp, 'b', ['data/shared/ownership.json']).status).toBe(0);

      const batch = commitGroup(repoDir, runnerTemp);
      expect(batch.status).toBe(1);
      expect(`${batch.stdout}${batch.stderr}`).toContain(
        'Crawler commit descriptor path conflict: data/shared/ownership.json (a,b)',
      );
      expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
        cwd: repoDir,
        encoding: 'utf8',
      }).split(/\s+/)[0]).toBe(base);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('commits a deferred deletion even when the live path is recreated before the batch', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'README.md'), 'grouped commit fixture\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"retire-me"}]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      rmSync(join(repoDir, 'data/jobs/by-crawler/a.json'));
      expect(deferGroupCommit(repoDir, runnerTemp, 'a').status).toBe(0);

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"recreated-too-late"}]\n');
      const firstBatch = commitGroup(repoDir, runnerTemp);
      expect(firstBatch.status, `${firstBatch.stdout}${firstBatch.stderr}`).toBe(0);
      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      expect(spawnSync('git', ['cat-file', '-e', 'origin/main:data/jobs/by-crawler/a.json'], {
        cwd: repoDir,
      }).status).not.toBe(0);

      const pushed = execFileSync('git', ['rev-parse', 'origin/main'], { cwd: repoDir, encoding: 'utf8' }).trim();
      const secondBatch = commitGroup(repoDir, runnerTemp);
      expect(secondBatch.status, `${secondBatch.stdout}${secondBatch.stderr}`).toBe(0);
      expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
        cwd: repoDir,
        encoding: 'utf8',
      }).split(/\s+/)[0]).toBe(pushed);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it.each<[string, string, string[]]>([
    ['active slice', 'data/jobs/by-crawler/a.json', []],
    ['crawler summary', 'data/jobs-crawler-summaries/by-crawler/a.json', []],
    ['translation cache', 'data/translation-cache/a.json', ['data/translation-cache/a.json']],
    ['explicit adapter', 'data/jobs-crawler-adapters/adapters/a.json', ['data/jobs-crawler-adapters/adapters/a.json']],
  ])('aborts instead of resurrecting a remotely deleted %s after defer', (_kind, targetPath, extraPaths) => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(dirname(join(repoDir, targetPath)), { recursive: true });
      writeFileSync(join(repoDir, targetPath), '{"state":"old"}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, targetPath), '{"state":"deferred"}\n');
      expect(deferGroupCommit(repoDir, runnerTemp, 'a', extraPaths).status).toBe(0);

      const remoteDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-remote-'));
      try {
        execFileSync('git', ['clone', '-q', originDir, remoteDir]);
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: remoteDir });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: remoteDir });
        rmSync(join(remoteDir, targetPath));
        execFileSync('git', ['add', '.'], { cwd: remoteDir });
        execFileSync('git', ['commit', '-q', '-m', 'retire slice'], { cwd: remoteDir });
        execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: remoteDir });

        const remoteDeletion = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: remoteDir,
          encoding: 'utf8',
        }).trim();
        const batch = commitGroup(repoDir, runnerTemp);
        expect(batch.status, `${batch.stdout}${batch.stderr}`).toBe(1);
        expect(`${batch.stdout}${batch.stderr}`).toContain(
          `snapshot conflicts with a newer remote deletion for ${targetPath}`,
        );
        expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
          cwd: repoDir,
          encoding: 'utf8',
        }).split(/\s+/)[0]).toBe(remoteDeletion);
      } finally {
        rmSync(remoteDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  // #7060 follow-up on #7054: the fail-closed abort's blast radius and
  // reachability on non-job paths (summary/translation-cache/adapter) were
  // unmeasured in production. Both open questions need queryable signal in
  // the batch's own Actions log, not just a passing unit test — this locks
  // in that the abort message tags its path class and that a per-run
  // summary line reports non-"unchanged" operations by class.
  it.each<[string, string, string[]]>([
    ['crawler summary', 'data/jobs-crawler-summaries/by-crawler/a.json', []],
    ['translation cache', 'data/translation-cache/a.json', ['data/translation-cache/a.json']],
    ['explicit adapter', 'data/jobs-crawler-adapters/adapters/a.json', ['data/jobs-crawler-adapters/adapters/a.json']],
  ])('tags the fail-closed abort for a remotely deleted %s with its path class', (_kind, targetPath, extraPaths) => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(dirname(join(repoDir, targetPath)), { recursive: true });
      writeFileSync(join(repoDir, targetPath), '{"state":"old"}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, targetPath), '{"state":"deferred"}\n');
      expect(deferGroupCommit(repoDir, runnerTemp, 'a', extraPaths).status).toBe(0);

      const remoteDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-remote-'));
      try {
        execFileSync('git', ['clone', '-q', originDir, remoteDir]);
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: remoteDir });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: remoteDir });
        rmSync(join(remoteDir, targetPath));
        execFileSync('git', ['add', '.'], { cwd: remoteDir });
        execFileSync('git', ['commit', '-q', '-m', 'retire slice'], { cwd: remoteDir });
        execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: remoteDir });

        const batch = commitGroup(repoDir, runnerTemp);
        expect(batch.status, `${batch.stdout}${batch.stderr}`).toBe(1);
        const kindToClass: Record<string, string> = {
          'crawler summary': 'summary',
          'translation cache': 'translation-cache',
          'explicit adapter': 'adapter',
        };
        expect(`${batch.stdout}${batch.stderr}`).toContain(
          `snapshot conflicts with a newer remote deletion for ${targetPath} (class=${kindToClass[_kind]})`,
        );
      } finally {
        rmSync(remoteDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('logs a per-class snapshot operation summary for a mixed non-job batch', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    const summaryPath = 'data/jobs-crawler-summaries/by-crawler/a.json';
    const cachePath = 'data/translation-cache/a.json';
    try {
      mkdirSync(dirname(join(repoDir, summaryPath)), { recursive: true });
      mkdirSync(dirname(join(repoDir, cachePath)), { recursive: true });
      execFileSync('git', ['add', '-A'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed', '--allow-empty'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, summaryPath), '{"state":"created"}\n');
      writeFileSync(join(repoDir, cachePath), '{"state":"created"}\n');
      expect(deferGroupCommit(repoDir, runnerTemp, 'a', [summaryPath, cachePath]).status).toBe(0);

      const batch = commitGroup(repoDir, runnerTemp);
      expect(batch.status, `${batch.stdout}${batch.stderr}`).toBe(0);
      expect(`${batch.stdout}${batch.stderr}`).toMatch(
        /snapshot operations by class \(excludes unchanged\):.*summary:create=1/,
      );
      expect(`${batch.stdout}${batch.stderr}`).toMatch(
        /snapshot operations by class \(excludes unchanged\):.*translation-cache:create=1/,
      );
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('does not build the remote ownership view for a batch whose primary slice is unchanged', () => {
    // A summary-only change used to download every remote slice (1,5 GB, 446 s on a Cloud Run job)
    // because the in-attempt check counted the unchanged, attribution-only slice as a primary slice.
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    const summaryPath = 'data/jobs-crawler-summaries/by-crawler/a.json';
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(dirname(join(repoDir, summaryPath)), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      writeFileSync(join(repoDir, summaryPath), '{"state":"first"}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, summaryPath), '{"state":"second"}\n');
      expect(deferGroupCommit(repoDir, runnerTemp, 'a', [summaryPath]).status).toBe(0);
      const batch = commitGroup(repoDir, runnerTemp);
      const log = `${batch.stdout}${batch.stderr}`;
      expect(batch.status, log).toBe(0);
      expect(log).toMatch(/snapshot operations by class \(excludes unchanged\):.*summary:modify=1/);
      expect(log).toContain('Pushed successfully');
      expect(log).not.toContain('ownership-view prepared');
      expect(log).not.toContain('extract remote crawler ownership view');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('still filters a NEW claim in a group batch: the unchanged-slice shortcut never skips a changed slice', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    const otherDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-other-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      const slice = (crawlerKey: string, jobs: unknown[]) => JSON.stringify({ crawlerKey, jobs }, null, 2) + '\n';
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), slice('a', []));
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), slice('b', []));
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      // Another writer publishes b with the URL first; ours then claims the same URL in a.
      const url = 'https://jobs.example.test/offene-stellen/group-batch-new-claim';
      const other = join(otherDir, 'clone');
      execFileSync('git', ['clone', '-q', originDir, other]);
      execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: other });
      execFileSync('git', ['config', 'user.name', 'Other'], { cwd: other });
      writeFileSync(join(other, 'data/jobs/by-crawler/b.json'), slice('b', [{ url }]));
      execFileSync('git', ['commit', '-q', '-am', 'b publishes first'], { cwd: other });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: other });

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), slice('a', [{ url }]));
      expect(deferGroupCommit(repoDir, runnerTemp, 'a').status).toBe(0);
      const batch = commitGroup(repoDir, runnerTemp);
      const log = `${batch.stdout}${batch.stderr}`;
      expect(batch.status, log).toBe(0);
      expect(log).toContain('ownership-view prepared');
      expect(log).toContain('ownership guard filtered claims from data/jobs/by-crawler/a.json');
      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const publishedA = JSON.parse(execFileSync('git', ['show', 'origin/main:data/jobs/by-crawler/a.json'], { cwd: repoDir, encoding: 'utf8' }));
      const publishedB = JSON.parse(execFileSync('git', ['show', 'origin/main:data/jobs/by-crawler/b.json'], { cwd: repoDir, encoding: 'utf8' }));
      expect(publishedA.jobs).toEqual([]);
      expect(publishedB.jobs).toEqual([{ url }]);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('publishes a group batch after blobless ownership prefetch only in commit mode', async () => {
    const { originDir, repoDir: seed } = initClonePair();
    const root = mkdtempSync(join(tmpdir(), 'gcd-grouped-blobless-'));
    const runner = join(root, 'runner');
    const ownSlice = 'data/jobs/by-crawler/a.json';
    const competingSlice = 'data/jobs/by-crawler/b.json';
    const competingJob = { url: 'https://jobs.example.test/claimed-by-b' };
    const newJob = { url: 'https://jobs.example.test/new-from-a' };
    const fixtureEnv = { ...process.env, GIT_ALLOW_PROTOCOL: 'file' };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, env: fixtureEnv, encoding: 'utf8' }).trim();
    const scriptEnv = {
      PATH: process.env.PATH ?? '',
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_TERMINAL_PROMPT: '0',
      DATA_PIPELINE_LEASE: '0',
      PREFETCH_REMOTE: 'origin',
      GOOGLE_APPLICATION_CREDENTIALS: '',
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      GITHUB_PAT: '',
      APP_TOKEN: '',
    };
    const writeSlice = (dir: string, path: string, crawlerKey: string, jobs: Array<{ url: string }>) =>
      writeFileSync(join(dir, path), `${JSON.stringify({ crawlerKey, jobs })}\n`);

    try {
      mkdirSync(dirname(join(seed, ownSlice)), { recursive: true });
      writeSlice(seed, ownSlice, 'a', []);
      git(seed, 'add', ownSlice);
      git(seed, 'commit', '-qm', 'seed');
      git(seed, 'push', '-q', 'origin', 'HEAD:main');
      git(originDir, 'config', 'uploadpack.allowFilter', 'true');
      git(originDir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
      git(root, 'clone', '-q', '--filter=blob:none', '--no-checkout', pathToFileURL(originDir).href, runner);
      git(runner, 'sparse-checkout', 'set', '--no-cone', `/${ownSlice}`);
      git(runner, 'checkout', '-q', 'main');
      git(runner, 'config', 'user.email', 'test@example.com');
      git(runner, 'config', 'user.name', 'Test');
      symlinkSync(join(ROOT, 'scripts'), join(runner, 'scripts'), 'dir');

      writeSlice(runner, ownSlice, 'a', [competingJob, newJob]);
      const deferred = deferGroupCommit(runner, root, 'a', [], GENERATION_TOKEN, scriptEnv);
      expect(deferred.status, `${deferred.stdout}${deferred.stderr}`).toBe(0);

      // The concurrent writer publishes after the runner took its local snapshot.
      writeSlice(seed, competingSlice, 'b', [competingJob]);
      git(seed, 'add', competingSlice);
      git(seed, 'commit', '-qm', 'b claims the job first');
      git(seed, 'push', '-q', 'origin', 'HEAD:main');
      const remoteBase = git(originDir, 'rev-parse', 'main');
      const competingBlob = git(originDir, 'rev-parse', `main:${competingSlice}`);
      git(runner, 'fetch', '-q', 'origin', 'main');
      const missingOwnershipBlobs = () =>
        git(runner, 'rev-list', '--objects', '--missing=print', 'origin/main:data/jobs/by-crawler')
          .split('\n').filter((line) => line.startsWith('?'));

      // Reuse the generated G24 commit step through the same runGroup function
      // as the CLI. The synthetic descriptor replaces the crawler, and the
      // remaining steps keep the fixture independent of external services.
      const group24 = loadGroupPlan('24');
      const noOp = { run: ':' };
      const plan = {
        ...group24,
        members: [{ ...group24.members[0], launch: noOp, result: noOp }],
        sharedLauncher: { ...noOp, name: STEP.sharedLauncher },
        aggregate: { run: 'echo wait_outcome=success >> "$GITHUB_OUTPUT"' },
        commit: { ...group24.commit, run: `exec > "$RUNNER_TEMP/commit.log" 2>&1\n${group24.commit.run}` },
        finalizer: { ...noOp, env: { CRAWLER_GENERATION_EXPECTED_CRAWLERS: '[]' } },
        ledger: noOp,
        failGate: noOp,
      };
      const run = (mode: 'shadow' | 'commit') => runGroup({
        group: '24',
        mode,
        waveId: '9001',
        token: GENERATION_TOKEN,
        stateDir: root,
        workDir: runner,
        env: scriptEnv,
        plan,
      });
      const receiptPath = join(root, 'crawler-generation/receipts/a.json');
      const shadow = await run('shadow');
      expect(shadow.ok).toBe(true);
      expect(shadow.commit).toBeNull();
      expect(existsSync(receiptPath)).toBe(false);
      expect(git(originDir, 'rev-parse', 'main')).toBe(remoteBase);
      expect(missingOwnershipBlobs()).toEqual([`?${competingBlob}`]);

      const delivery = await run('commit');
      const logPath = join(root, 'commit.log');
      const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
      expect(delivery.commit, log).toBe(0);
      expect(delivery.ok, log).toBe(true);
      expect(log).toContain('prefetch-missing-blobs: 1 blobs under data/jobs/by-crawler fetched in one request');
      expect(log).toContain('ownership-view prepared');
      expect(missingOwnershipBlobs()).toEqual([]);

      const published = git(originDir, 'rev-parse', 'main');
      expect(git(originDir, 'rev-parse', 'main^')).toBe(remoteBase);
      expect(JSON.parse(git(originDir, 'show', `main:${ownSlice}`))).toEqual({ crawlerKey: 'a', jobs: [newJob] });
      expect(git(originDir, 'rev-parse', `main:${competingSlice}`)).toBe(competingBlob);
      const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
      expect(receipt).toMatchObject({
        generationToken: GENERATION_TOKEN,
        crawlerId: 'a',
        commit: published,
        remoteBaseCommit: remoteBase,
        outcome: 'pushed',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(originDir, { recursive: true, force: true });
      rmSync(seed, { recursive: true, force: true });
    }
  });

  it('still builds the remote ownership view when the primary slice changes', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"},{"id":"a2"}]\n');
      expect(deferGroupCommit(repoDir, runnerTemp, 'a').status).toBe(0);
      const batch = commitGroup(repoDir, runnerTemp);
      const log = `${batch.stdout}${batch.stderr}`;
      expect(batch.status, log).toBe(0);
      expect(log).toContain('ownership-view prepared');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('keeps create, unchanged and explicit delete semantics distinct for non-job descriptor paths', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    const root = 'data/jobs-crawler-adapters/adapters';
    const createPath = `${root}/create.json`;
    const unchangedPath = `${root}/unchanged.json`;
    const deletePath = `${root}/delete.json`;
    try {
      mkdirSync(join(repoDir, root), { recursive: true });
      writeFileSync(join(repoDir, unchangedPath), '{"state":"same"}\n');
      writeFileSync(join(repoDir, deletePath), '{"state":"delete-me"}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeFileSync(join(repoDir, createPath), '{"state":"created"}\n');
      rmSync(join(repoDir, deletePath));
      expect(deferGroupCommit(repoDir, runnerTemp, 'a', [createPath, unchangedPath, deletePath]).status).toBe(0);

      const remoteDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-remote-'));
      try {
        execFileSync('git', ['clone', '-q', originDir, remoteDir]);
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: remoteDir });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: remoteDir });
        rmSync(join(remoteDir, unchangedPath));
        execFileSync('git', ['add', '.'], { cwd: remoteDir });
        execFileSync('git', ['commit', '-q', '-m', 'delete unchanged path remotely'], { cwd: remoteDir });
        execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: remoteDir });
      } finally {
        rmSync(remoteDir, { recursive: true, force: true });
      }

      writeFileSync(join(repoDir, deletePath), '{"state":"recreated-too-late"}\n');
      const firstBatch = commitGroup(repoDir, runnerTemp);
      expect(firstBatch.status, `${firstBatch.stdout}${firstBatch.stderr}`).toBe(0);
      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      expect(execFileSync('git', ['show', `origin/main:${createPath}`], {
        cwd: repoDir,
        encoding: 'utf8',
      })).toBe('{"state":"created"}\n');
      for (const absentPath of [unchangedPath, deletePath]) {
        expect(spawnSync('git', ['cat-file', '-e', `origin/main:${absentPath}`], { cwd: repoDir }).status).not.toBe(0);
      }

      const pushed = execFileSync('git', ['rev-parse', 'origin/main'], { cwd: repoDir, encoding: 'utf8' }).trim();
      const secondBatch = commitGroup(repoDir, runnerTemp);
      expect(secondBatch.status, `${secondBatch.stdout}${secondBatch.stderr}`).toBe(0);
      expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], {
        cwd: repoDir,
        encoding: 'utf8',
      }).split(/\s+/)[0]).toBe(pushed);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('rejects repository-escaping descriptor paths at defer time', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      const deferred = deferGroupCommit(repoDir, runnerTemp, 'a', ['../escape.json']);
      expect(deferred.status).toBe(1);
      expect(`${deferred.stdout}${deferred.stderr}`).toContain('Invalid crawler commit descriptor path');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('persists successful crawler descriptors in one ancestor commit and is idempotent', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-runner-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data/jobs-crawler-adapters/adapters'), { recursive: true });
      for (const crawlerId of ['a', 'b', 'failed']) {
        writeFileSync(join(repoDir, `data/jobs/by-crawler/${crawlerId}.json`), '[]\n');
      }
      for (const crawlerId of ['b', 'failed']) {
        writeFileSync(join(repoDir, `data/jobs-crawler-adapters/adapters/${crawlerId}.json`), '{}\n');
      }
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), '[{"id":"b1"}]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/failed.json'), '[{"id":"partial"}]\n');
      writeFileSync(join(repoDir, 'data/jobs-crawler-adapters/adapters/b.json'), '{"status":"complete"}\n');
      writeFileSync(join(repoDir, 'data/jobs-crawler-adapters/adapters/failed.json'), '{"status":"partial"}\n');

      expect(deferGroupCommit(repoDir, runnerTemp, 'a', ['data/jobs-crawler-adapters/']).status).toBe(0);
      expect(deferGroupCommit(repoDir, runnerTemp, 'b', ['data/jobs-crawler-adapters/']).status).toBe(0);
      expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { cwd: repoDir, encoding: 'utf8' }).split(/\s+/)[0]).toBe(base);

      const firstBatch = commitGroup(repoDir, runnerTemp);
      expect(firstBatch.status, `${firstBatch.stdout}${firstBatch.stderr}`).toBe(0);
      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const pushed = execFileSync('git', ['rev-parse', 'origin/main'], { cwd: repoDir, encoding: 'utf8' }).trim();
      expect(execFileSync('git', ['rev-list', '--count', `${base}..${pushed}`], { cwd: repoDir, encoding: 'utf8' }).trim()).toBe('1');
      expect(execFileSync('git', ['show', `${pushed}:data/jobs/by-crawler/a.json`], { cwd: repoDir, encoding: 'utf8' })).toContain('a1');
      expect(execFileSync('git', ['show', `${pushed}:data/jobs/by-crawler/b.json`], { cwd: repoDir, encoding: 'utf8' })).toContain('b1');
      expect(execFileSync('git', ['show', `${pushed}:data/jobs/by-crawler/failed.json`], { cwd: repoDir, encoding: 'utf8' })).toBe('[]\n');
      expect(execFileSync('git', ['show', `${pushed}:data/jobs-crawler-adapters/adapters/b.json`], { cwd: repoDir, encoding: 'utf8' })).toContain('complete');
      expect(execFileSync('git', ['show', `${pushed}:data/jobs-crawler-adapters/adapters/failed.json`], { cwd: repoDir, encoding: 'utf8' })).toBe('{}\n');

      const receiptRoot = join(runnerTemp, 'crawler-generation', 'receipts');
      const receipts = ['a', 'b'].map((crawlerId) => JSON.parse(readFileSync(join(receiptRoot, `${crawlerId}.json`), 'utf8')));
      expect(receipts.map(({ outcome }) => outcome)).toEqual(['pushed', 'pushed']);
      expect(new Set(receipts.map(({ commit }) => commit))).toEqual(new Set([pushed]));
      expect(new Set(receipts.map(({ remoteBaseCommit }) => remoteBaseCommit))).toEqual(new Set([base]));
      expect(existsSync(join(receiptRoot, 'failed.json'))).toBe(false);

      const secondBatch = commitGroup(repoDir, runnerTemp);
      expect(secondBatch.status, `${secondBatch.stdout}${secondBatch.stderr}`).toBe(0);
      expect(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { cwd: repoDir, encoding: 'utf8' }).split(/\s+/)[0]).toBe(pushed);
      for (const crawlerId of ['a', 'b']) {
        const receipt = JSON.parse(readFileSync(join(receiptRoot, `${crawlerId}.json`), 'utf8'));
        expect(receipt).toMatchObject({ crawlerId, outcome: 'noop', commit: pushed, remoteBaseCommit: pushed });
      }
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('survives a remote divergence without touching the sibling\'s dirty worktree files (no stash, no rebase)', () => {
    const { originDir, repoDir } = initClonePair();
    // Second clone simulates ANOTHER group's runner pushing to origin
    // after this workspace was checked out.
    const otherDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-other-'));

    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/c.json'), '[]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      // Remote moves AFTER our checkout: crawler "c" (another group) pushes.
      execFileSync('git', ['clone', '-q', originDir, join(otherDir, 'clone')]);
      const otherClone = join(otherDir, 'clone');
      execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: otherClone });
      execFileSync('git', ['config', 'user.name', 'Other'], { cwd: otherClone });
      writeFileSync(join(otherClone, 'data/jobs/by-crawler/c.json'), '[{"id":"c1"}]\n');
      execFileSync('git', ['add', '.'], { cwd: otherClone });
      execFileSync('git', ['commit', '-q', '-m', 'other group: crawler c'], { cwd: otherClone });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: otherClone });

      // Meanwhile, in THIS shared workspace: crawler "a" finished (invokes the
      // script), sibling crawler "b" is still mid-run with a dirty slice.
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), '[{"id":"b1"}]\n');

      runScript(repoDir, 'data/jobs/by-crawler/a.json');

      // The sibling's dirty file must be EXACTLY as the sibling left it —
      // not stashed, not reverted, not merged away.
      expect(readFileSync(join(repoDir, 'data/jobs/by-crawler/b.json'), 'utf-8')).toBe('[{"id":"b1"}]\n');
      const stashList = execFileSync('git', ['stash', 'list'], { cwd: repoDir, encoding: 'utf-8' });
      expect(stashList.trim()).toBe('');

      // origin/main has BOTH crawler c's earlier push AND crawler a's data,
      // but crawler a's commit contains ONLY its own file.
      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const committedFiles = execFileSync(
        'git',
        ['show', '--stat', '--format=', 'origin/main'],
        { cwd: repoDir, encoding: 'utf-8' },
      );
      expect(committedFiles).toContain('a.json');
      expect(committedFiles).not.toContain('b.json');
      expect(committedFiles).not.toContain('c.json');
      const aRemote = execFileSync('git', ['show', 'origin/main:data/jobs/by-crawler/a.json'], { cwd: repoDir, encoding: 'utf-8' });
      expect(aRemote).toContain('a1');
      const cRemote = execFileSync('git', ['show', 'origin/main:data/jobs/by-crawler/c.json'], { cwd: repoDir, encoding: 'utf-8' });
      expect(cRemote).toContain('c1');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('fails the batch after a published tree loses receipt output, then heals it on the same-token retry', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-receipt-retry-'));
    const shimDir = mkdtempSync(join(tmpdir(), 'gcd-node-receipt-shim-'));
    const failureMarker = join(shimDir, 'failed-once');
    const githubOutput = join(runnerTemp, 'github-output.txt');
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      expect(deferGroupCommit(repoDir, runnerTemp, 'a').status).toBe(0);

      writeFileSync(failureMarker, '0\n');
      writeFileSync(
        join(shimDir, 'node'),
        `#!/bin/bash
for arg in "$@"; do
  if [ "$arg" = "--batch-receipts" ] && [ "$(cat ${JSON.stringify(failureMarker)})" = "0" ]; then
    printf 'synthetic receipt write failure\\n' >&2
    printf '1\\n' > ${JSON.stringify(failureMarker)}
    exit 1
  fi
done
exec ${JSON.stringify(process.execPath)} "$@"
`,
      );
      chmodSync(join(shimDir, 'node'), 0o755);

      const firstBatch = commitGroup(repoDir, runnerTemp, {
        PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
        GITHUB_OUTPUT: githubOutput,
      });
      const firstOutput = `${firstBatch.stdout}${firstBatch.stderr}`;
      expect(firstBatch.status, firstOutput).toBe(46);
      expect(firstOutput).toContain('delivery receipt failed');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      expect(execFileSync('git', ['show', 'origin/main:data/jobs/by-crawler/a.json'], {
        cwd: repoDir,
        encoding: 'utf8',
      })).toContain('a1');
      const published = execFileSync('git', ['rev-parse', 'origin/main'], {
        cwd: repoDir,
        encoding: 'utf8',
      }).trim();
      const receiptPath = join(runnerTemp, 'crawler-generation', 'receipts', 'a.json');
      expect(existsSync(receiptPath)).toBe(false);

      const retry = commitGroup(repoDir, runnerTemp, { GITHUB_OUTPUT: githubOutput });
      expect(retry.status, `${retry.stdout}${retry.stderr}`).toBe(0);
      expect(JSON.parse(readFileSync(receiptPath, 'utf8'))).toMatchObject({
        crawlerId: 'a',
        outcome: 'noop',
      });
      expect(readFileSync(githubOutput, 'utf8')).toBe(`has_changes=true\nfinal_commit=${published}\n`);
    } finally {
      rmSync(shimDir, { recursive: true, force: true });
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('repairs every missing receipt without reacquiring the global data lease', () => {
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-receipt-only-repair-'));
    const shimDir = mkdtempSync(join(tmpdir(), 'gcd-node-receipt-only-shim-'));
    const failureMarker = join(shimDir, 'failed-once');
    const githubOutput = join(runnerTemp, 'github-output.txt');
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      for (const crawlerId of ['a', 'b']) {
        writeFileSync(join(repoDir, 'data/jobs/by-crawler/' + crawlerId + '.json'), '[]\n');
      }
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      for (const crawlerId of ['a', 'b']) {
        writeFileSync(
          join(repoDir, 'data/jobs/by-crawler/' + crawlerId + '.json'),
          '[{"id":"' + crawlerId + '1"}]\n',
        );
        expect(deferGroupCommit(repoDir, runnerTemp, crawlerId).status).toBe(0);
      }

      writeFileSync(failureMarker, '0\n');
      const shim = [
        '#!/bin/bash',
        'for arg in "$@"; do',
        '  if [ "$arg" = "--batch-receipts" ] && [ "$(cat ' + JSON.stringify(failureMarker) + ')" = "0" ]; then',
        "    printf 'synthetic receipt write failure\\n' >&2",
        "    printf '1\\n' > " + JSON.stringify(failureMarker),
        '    exit 1',
        '  fi',
        'done',
        'exec ' + JSON.stringify(process.execPath) + ' "$@"',
        '',
      ].join('\n');
      writeFileSync(join(shimDir, 'node'), shim);
      chmodSync(join(shimDir, 'node'), 0o755);

      const firstBatch = commitGroup(repoDir, runnerTemp, {
        PATH: shimDir + delimiter + (process.env.PATH ?? ''),
        GITHUB_OUTPUT: githubOutput,
      });
      expect(firstBatch.status, firstBatch.stdout + firstBatch.stderr).toBe(46);

      const repair = repairGroupReceipts(repoDir, runnerTemp, {
        DATA_PIPELINE_LEASE: '1',
        GITHUB_OUTPUT: githubOutput,
      });
      expect(repair.status, repair.stdout + repair.stderr).toBe(0);
      const published = execFileSync('git', ['rev-parse', 'origin/main'], {
        cwd: repoDir,
        encoding: 'utf8',
      }).trim();
      expect(JSON.parse(readFileSync(join(runnerTemp, 'crawler-generation/receipts/a.json'), 'utf8')).crawlerId)
        .toBe('a');
      expect(JSON.parse(readFileSync(join(runnerTemp, 'crawler-generation/receipts/b.json'), 'utf8')).crawlerId)
        .toBe('b');
      expect(readFileSync(githubOutput, 'utf8')).toBe('has_changes=true\nfinal_commit=' + published + '\n');
      expect(repair.stdout + repair.stderr).toContain('without reacquiring the data-pipeline lease');
    } finally {
      rmSync(shimDir, { recursive: true, force: true });
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('does not publish a local AI cache from the sequential directory-wide writer', () => {
    const { originDir, repoDir } = initClonePair();
    const otherDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-other-'));

    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      mkdirSync(join(repoDir, 'data'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
      writeFileSync(join(repoDir, 'data/jobs-ai-cache.json'), '{"seed":1}\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      // Another group's crawler adds its legacy cache entry on the remote.
      execFileSync('git', ['clone', '-q', originDir, join(otherDir, 'clone')]);
      const otherClone = join(otherDir, 'clone');
      execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: otherClone });
      execFileSync('git', ['config', 'user.name', 'Other'], { cwd: otherClone });
      writeFileSync(join(otherClone, 'data/jobs-ai-cache.json'), '{"seed":1,"remoteEntry":2}\n');
      execFileSync('git', ['add', '.'], { cwd: otherClone });
      execFileSync('git', ['commit', '-q', '-m', 'other group: ai-cache'], { cwd: otherClone });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: otherClone });

      // This workspace's crawler also has a local-only cache update. The
      // directory-wide writer must publish the slice without carrying it into
      // the data commit now that the cache lives in Actions cache.
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      writeFileSync(join(repoDir, 'data/jobs-ai-cache.json'), '{"seed":1,"localEntry":3}\n');

      runScript(repoDir, '');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const remoteCache = JSON.parse(
        execFileSync('git', ['show', 'origin/main:data/jobs-ai-cache.json'], { cwd: repoDir, encoding: 'utf-8' }),
      );
      expect(remoteCache).toMatchObject({ seed: 1, remoteEntry: 2 });
      expect(remoteCache).not.toHaveProperty('localEntry');
      expect(readFileSync(join(repoDir, 'data/jobs-ai-cache.json'), 'utf-8')).toContain('localEntry');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  // Regression coverage for issue #4603: a job slice's array-merge must not
  // resurrect a record the remote side already deleted just because the
  // local (stale) snapshot still has it edited. Concretely: a crawl-time
  // merge collapses two URL-variant postings sharing one stable `id` into a
  // single surviving record (remote push). Meanwhile a long-running sibling
  // process (e.g. translate-pending's slug-regen) started from a snapshot
  // taken BEFORE that collapse — its local worktree still has both records,
  // one of them cosmetically touched. The 3-way merge must respect the
  // remote-side deletion instead of letting the stale local edit resurrect
  // the retired record (previously: mergeArray always kept a "touched" key
  // from local even when remote no longer had it at all).
  it('does not resurrect a job record the remote side already collapsed away, even if local touched it', () => {
    const { originDir, repoDir } = initClonePair();
    const otherDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-other-'));

    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      const base = [
        { id: 'j1', url: 'https://x.example/old' },
        { id: 'j1', url: 'https://x.example/new', title: 'v1' },
      ];
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), `${JSON.stringify(base)}\n`);
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      // The crawler's own dedicated crawl runs concurrently and pushes the
      // collapsed (correct) state: only the "new" URL variant survives.
      execFileSync('git', ['clone', '-q', originDir, join(otherDir, 'clone')]);
      const otherClone = join(otherDir, 'clone');
      execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: otherClone });
      execFileSync('git', ['config', 'user.name', 'Other'], { cwd: otherClone });
      const collapsed = [{ id: 'j1', url: 'https://x.example/new', title: 'v1' }];
      writeFileSync(join(otherClone, 'data/jobs/by-crawler/a.json'), `${JSON.stringify(collapsed)}\n`);
      execFileSync('git', ['add', '.'], { cwd: otherClone });
      execFileSync('git', ['commit', '-q', '-m', 'crawler: collapse duplicate req id'], { cwd: otherClone });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: otherClone });

      // Meanwhile this workspace (simulating translate-pending, started from
      // the pre-collapse snapshot) cosmetically touches the now-retired "old"
      // record — it never re-fetched, so it still has both.
      const staleLocal = [
        { id: 'j1', url: 'https://x.example/old', note: 'slug-regen touched me' },
        { id: 'j1', url: 'https://x.example/new', title: 'v1' },
      ];
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), `${JSON.stringify(staleLocal)}\n`);

      runScript(repoDir, 'data/jobs/by-crawler/a.json');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const merged = JSON.parse(
        execFileSync('git', ['show', 'origin/main:data/jobs/by-crawler/a.json'], { cwd: repoDir, encoding: 'utf-8' }),
      );
      expect(merged).toHaveLength(1);
      expect(merged[0].url).toBe('https://x.example/new');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('carries a path-bound housekeeping proof through a 3-way slice merge', () => {
    const { originDir, repoDir } = initClonePair();
    const otherDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-other-'));
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-proof-'));

    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      const removed = {
        id: 'closed',
        url: 'https://convit.example/closed',
        description: 'x'.repeat(1_400_000),
      };
      const retained = {
        id: 'retained',
        url: 'https://convit.example/retained',
        description: 'y'.repeat(100_000),
      };
      writeFileSync(
        join(repoDir, 'data/jobs/by-crawler/a.json'),
        `${JSON.stringify([removed, retained])}\n`,
      );
      const baseRaw = readFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), 'utf8');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      const proofBaseSha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: repoDir,
        encoding: 'utf8',
      }).trim();

      // The local cleanup result removes only the definitively dead record.
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), `${JSON.stringify([retained])}\n`);
      const proofDir = join(runnerTemp, 'frontaliere-housekeeping-proofs');
      const proofPath = join(proofDir, 'data/jobs/by-crawler/a.json.housekeeping-proof.json');
      mkdirSync(join(proofDir, 'data/jobs/by-crawler'), { recursive: true });
      const candidateRaw = `${JSON.stringify([retained])}\n`;
      writeFileSync(proofPath, `${JSON.stringify({
        schemaVersion: 2,
        path: 'data/jobs/by-crawler/a.json',
        baseDigest: sha256(baseRaw),
        candidateDigest: sha256(candidateRaw),
        baseSha: proofBaseSha,
        runId: 'proof-group-run',
        runAttempt: '1',
        entries: [{ job: removed, definitive: true, reason: 'http-404' }],
      })}\n`);

      // A concurrent writer changes the retained record on origin/main. This
      // forces the isolated commit path to run its 3-way JSON merge before the
      // final accumulator guard sees the candidate shrink.
      execFileSync('git', ['clone', '-q', originDir, join(otherDir, 'clone')]);
      const otherClone = join(otherDir, 'clone');
      execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: otherClone });
      execFileSync('git', ['config', 'user.name', 'Other'], { cwd: otherClone });
      const remoteRetained = { ...retained, title: 'remote update' };
      writeFileSync(
        join(otherClone, 'data/jobs/by-crawler/a.json'),
        `${JSON.stringify([removed, remoteRetained])}\n`,
      );
      execFileSync('git', ['add', '.'], { cwd: otherClone });
      execFileSync('git', ['commit', '-q', '-m', 'other writer: update retained job'], { cwd: otherClone });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: otherClone });

      runScript(repoDir, 'data/jobs/by-crawler/a.json', '', {
        JOBS_HOUSEKEEPING_PROOF_DIR: proofDir,
        HOUSEKEEPING_BASE_SHA: proofBaseSha,
        GITHUB_SHA: proofBaseSha,
        GITHUB_RUN_ID: 'proof-group-run',
        GITHUB_RUN_ATTEMPT: '1',
      });

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const merged = JSON.parse(execFileSync(
        'git',
        ['show', 'origin/main:data/jobs/by-crawler/a.json'],
        { cwd: repoDir, encoding: 'utf-8' },
      ));
      expect(merged).toHaveLength(1);
      expect(merged[0]).toMatchObject({ id: 'retained', title: 'remote update' });

      // The sidecar is deliberately left in place. A second invocation with
      // a different local snapshot must not reuse the first run's proof when
      // that proof is actually needed: another writer resurrects the large
      // record on origin, so dropping it again is a catastrophic shrink.
      execFileSync('git', ['pull', '-q', 'origin', 'main'], { cwd: otherClone });
      writeFileSync(
        join(otherClone, 'data/jobs/by-crawler/a.json'),
        `${JSON.stringify([removed, remoteRetained])}\n`,
      );
      execFileSync('git', ['add', '.'], { cwd: otherClone });
      execFileSync('git', ['commit', '-q', '-m', 'other writer: resurrect removed job'], { cwd: otherClone });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: otherClone });
      const changedCandidate = `${JSON.stringify([{ ...retained, title: 'different snapshot' }])}\n`;
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), changedCandidate);
      const stale = spawnSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'second update'], {
        cwd: repoDir,
        encoding: 'utf8',
        env: {
          ...groupEnv(repoDir, runnerTemp),
          JOBS_SLICE_FILE: 'data/jobs/by-crawler/a.json',
          JOBS_HOUSEKEEPING_PROOF_DIR: proofDir,
          HOUSEKEEPING_BASE_SHA: proofBaseSha,
          GITHUB_SHA: proofBaseSha,
          GITHUB_RUN_ID: 'proof-group-run-2',
          GITHUB_RUN_ATTEMPT: '1',
        },
      });
      expect(stale.status).toBe(1);
      expect(`${stale.stdout}${stale.stderr}`).toContain('stale housekeeping proof');
      expect(stale.stdout).toContain('catastrophic crawler slice shrink with a rejected housekeeping proof');
      expect(stale.stdout).not.toContain('allowed proven-housekeeping-prune');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(otherDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  it('publishes a multi-crawler group whose housekeeping proofs were written after the crawl rewrote the slices', () => {
    // 2026-09-28 wave (corpus runs 36372937321, 36373092283, 36373161134,
    // 36373227950, 36373563676): one crawler per group pruned dead URLs, the
    // proof base digest was the crawler's fresh slice, and the commit helper
    // compared it with the checkout blob => "snapshot digest mismatch" and the
    // whole group unpublished, on shrinks as small as 35 -> 34 jobs.
    const { originDir, repoDir } = initClonePair();
    const runnerTemp = mkdtempSync(join(tmpdir(), 'gcd-grouped-proof-group-'));
    const slice = (crawlerId: string) => join(repoDir, `data/jobs/by-crawler/${crawlerId}.json`);
    const job = (crawlerId: string, index: number, extra: Record<string, unknown> = {}) => ({
      id: `${crawlerId}-${index}`,
      url: `https://${crawlerId}.example/${index}`,
      description: 'd'.repeat(500),
      ...extra,
    });
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      const bigDead = job('big', 0, { description: 'x'.repeat(1_400_000) });
      const bigKept = job('big', 1, { description: 'y'.repeat(100_000) });
      const smallJobs = Array.from({ length: 35 }, (_, index) => job('small', index));
      writeFileSync(slice('big'), `${JSON.stringify([bigDead, bigKept])}\n`);
      writeFileSync(slice('small'), `${JSON.stringify(smallJobs)}\n`);
      writeFileSync(slice('plain'), `${JSON.stringify([job('plain', 0)])}\n`);
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

      const proofDir = join(runnerTemp, 'frontaliere-housekeeping-proofs');
      const crawlThenCleanup = (crawlerId: string, crawled: unknown[], cleaned: unknown[], dead: unknown[]) => {
        // The crawler rewrites the slice first (fresh crawledAt), then
        // cleanup-jobs reads THAT content and prunes the dead URLs.
        const crawledRaw = `${JSON.stringify(crawled)}\n`;
        const cleanedRaw = `${JSON.stringify(cleaned)}\n`;
        writeFileSync(slice(crawlerId), cleanedRaw);
        mkdirSync(join(proofDir, 'data/jobs/by-crawler'), { recursive: true });
        writeFileSync(join(proofDir, `data/jobs/by-crawler/${crawlerId}.json.housekeeping-proof.json`), `${JSON.stringify({
          schemaVersion: 2,
          path: `data/jobs/by-crawler/${crawlerId}.json`,
          baseDigest: sha256(crawledRaw),
          candidateDigest: sha256(cleanedRaw),
          baseSha: head,
          runId: 'proof-group-run',
          runAttempt: '1',
          entries: dead.map((deadJob) => ({ job: deadJob, definitive: true, reason: 'http-404' })),
        })}\n`);
      };
      const refreshed = (value: Record<string, unknown>) => ({ ...value, crawledAt: '2026-09-28T03:20:00Z' });
      crawlThenCleanup('big', [refreshed(bigDead), refreshed(bigKept)], [refreshed(bigKept)], [refreshed(bigDead)]);
      crawlThenCleanup('small', smallJobs.map(refreshed), smallJobs.slice(0, 34).map(refreshed), [refreshed(smallJobs[34])]);
      writeFileSync(slice('plain'), `${JSON.stringify([refreshed(job('plain', 0))])}\n`);

      const runEnv = { GITHUB_RUN_ID: 'proof-group-run', GITHUB_RUN_ATTEMPT: '1' };
      for (const crawlerId of ['big', 'small', 'plain']) {
        const deferred = deferGroupCommit(repoDir, runnerTemp, crawlerId, [], GENERATION_TOKEN, runEnv);
        expect(deferred.status, `${deferred.stdout}${deferred.stderr}`).toBe(0);
      }
      const batch = spawnSync(BASH_BIN, [SCRIPT_PATH, '--group-batch', 'batch update'], {
        cwd: repoDir,
        encoding: 'utf8',
        env: { ...groupEnv(repoDir, runnerTemp), ...runEnv },
      });
      const output = `${batch.stdout}${batch.stderr}`;
      expect(batch.status, output).toBe(0);
      expect(output).not.toContain('stale housekeeping proof');
      expect(output).toContain('allowed proven-housekeeping-prune for data/jobs/by-crawler/big.json');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const pushed = (crawlerId: string) => JSON.parse(execFileSync(
        'git',
        ['show', `origin/main:data/jobs/by-crawler/${crawlerId}.json`],
        { cwd: repoDir, encoding: 'utf8' },
      ));
      expect(pushed('big').map((entry: { id: string }) => entry.id)).toEqual(['big-1']);
      expect(pushed('small')).toHaveLength(34);
      expect(pushed('plain')[0]).toMatchObject({ id: 'plain-0', crawledAt: '2026-09-28T03:20:00Z' });
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });

  // Regression coverage for issue 4433: a job's array-merge must not let a
  // "touched" local job wholesale-replace a matched remote job and silently
  // discard the remote side's OWN independent field-level gains. Concretely:
  // a long-running translate-pending run holds a stale checkout of a job and
  // touches only an UNRELATED field (e.g. crawledAt); meanwhile a separate,
  // faster writer independently appends a new previousSlugs entry to the
  // SAME job on origin/main (e.g. a concurrent slug-rename). Both edits are
  // legitimate and target different fields of the same record, so the 3-way
  // merge must reconcile them field-by-field — not let whichever side is
  // "touched" win the whole record and drop the other side's addition.
  it('reconciles independent field-level edits to the SAME matched job instead of one side clobbering the other', () => {
    const { originDir, repoDir } = initClonePair();
    const otherDir = mkdtempSync(join(tmpdir(), 'gcd-grouped-other-'));

    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      const base = [
        {
          id: 'j1',
          url: 'https://x.example/job',
          crawledAt: '2026-06-01',
          previousSlugs: ['old-slug-a', 'old-slug-b'],
        },
      ];
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), `${JSON.stringify(base)}\n`);
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      // A separate writer (e.g. a concurrent slug-rename) independently
      // appends a NEW previousSlugs entry to the same job on the remote.
      execFileSync('git', ['clone', '-q', originDir, join(otherDir, 'clone')]);
      const otherClone = join(otherDir, 'clone');
      execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: otherClone });
      execFileSync('git', ['config', 'user.name', 'Other'], { cwd: otherClone });
      const remote = [
        {
          id: 'j1',
          url: 'https://x.example/job',
          crawledAt: '2026-06-01',
          previousSlugs: ['old-slug-a', 'old-slug-b', 'concurrent-rename-slug'],
        },
      ];
      writeFileSync(join(otherClone, 'data/jobs/by-crawler/a.json'), `${JSON.stringify(remote)}\n`);
      execFileSync('git', ['add', '.'], { cwd: otherClone });
      execFileSync('git', ['commit', '-q', '-m', 'crawler: rename slug'], { cwd: otherClone });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: otherClone });

      // Meanwhile this workspace (simulating translate-pending, started from
      // the pre-rename snapshot) touches only an UNRELATED field — it never
      // re-fetched, so its own previousSlugs copy is still the stale 2-entry
      // array.
      const staleLocal = [
        {
          id: 'j1',
          url: 'https://x.example/job',
          crawledAt: '2026-07-01',
          previousSlugs: ['old-slug-a', 'old-slug-b'],
        },
      ];
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), `${JSON.stringify(staleLocal)}\n`);

      runScript(repoDir, 'data/jobs/by-crawler/a.json');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const merged = JSON.parse(
        execFileSync('git', ['show', 'origin/main:data/jobs/by-crawler/a.json'], { cwd: repoDir, encoding: 'utf-8' }),
      );
      expect(merged).toHaveLength(1);
      // Local's unrelated field edit must survive...
      expect(merged[0].crawledAt).toBe('2026-07-01');
      // ...AND remote's independently-added previousSlugs entry must not be
      // silently dropped just because local also touched the same record.
      expect(merged[0].previousSlugs).toEqual(
        expect.arrayContaining(['old-slug-a', 'old-slug-b', 'concurrent-rename-slug']),
      );
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('commits a brand-new untracked slice file (first-ever run of a crawler in a group)', () => {
    const { originDir, repoDir } = initClonePair();
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/existing.json'), '[]\n');
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      // New crawler's very first slice: untracked file, no tracked change at
      // all. The legacy whole-tree early-exit would have said "No changes
      // detected" and silently skipped the commit.
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/newbie.json'), '[{"id":"n1"}]\n');

      runScript(repoDir, 'data/jobs/by-crawler/newbie.json');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const remote = execFileSync('git', ['show', 'origin/main:data/jobs/by-crawler/newbie.json'], { cwd: repoDir, encoding: 'utf-8' });
      expect(remote).toContain('n1');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  // Exit-42 classification (PR #4056 round-1): 42 = PUSH_CONTENTION_EXHAUSTED
  // may ONLY fire when the LAST push attempt failed with a ref rejection/race
  // (rejected / fetch first / cannot lock ref / non-fast-forward). Any other
  // terminal failure (network outage, auth expiry, hook decline) must stay
  // exit 1 — the grouped workflows absorb 42 as "self-heals next run", and an
  // outage silently classified as contention would turn a real failure into a
  // green step. Simulated deterministically with a PATH `git` shim that fails
  // every `git push` with a canned output and delegates everything else to
  // the real git; MAX_PUSH_ATTEMPTS=1 exhausts the loop on the first attempt.
  function runScriptWithPushShim(
    repoDir: string,
    sliceFile: string | undefined,
    pushFailureOutput: string,
    githubOutput = '',
    maxPushAttempts = '1',
  ) {
    const realGit = execFileSync('which', ['git'], { encoding: 'utf-8' }).trim();
    const shimDir = mkdtempSync(join(tmpdir(), 'gcd-git-shim-'));
    const outputFile = join(shimDir, 'push-output.txt');
    const pushCountFile = join(shimDir, 'push-count.txt');
    writeFileSync(outputFile, pushFailureOutput);
    writeFileSync(pushCountFile, '');
    writeFileSync(
      join(shimDir, 'git'),
      `#!/bin/bash\nfor arg in "$@"; do\n  if [ "$arg" = "push" ]; then\n    echo x >> '${pushCountFile}'\n    cat '${outputFile}' >&2\n    exit 1\n  fi\ndone\nexec '${realGit}' "$@"\n`,
    );
    chmodSync(join(shimDir, 'git'), 0o755);
    // Backoff sleeps are irrelevant to the classification under test.
    writeFileSync(join(shimDir, 'sleep'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(shimDir, 'sleep'), 0o755);

    const result = spawnSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'test commit'], {
      cwd: repoDir,
      encoding: 'utf-8',
      env: {
        ...process.env,
        PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
        MAX_PUSH_ATTEMPTS: maxPushAttempts,
        ...(sliceFile ? { JOBS_SLICE_FILE: sliceFile } : {}),
        SKIP_AI_TRANSLATION: '1',
        SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
        GH_TOKEN: '',
        GITHUB_TOKEN: '',
        GITHUB_RUN_ID: '',
        GITHUB_REPOSITORY: '',
        GITHUB_OUTPUT: githubOutput,
      },
    });
    const pushes = readFileSync(pushCountFile, 'utf-8').split('\n').filter(Boolean).length;
    rmSync(shimDir, { recursive: true, force: true });
    return Object.assign(result, { pushes });
  }

  function seedRepoWithPendingSlice(repoDir: string) {
    mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
    writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[]\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir });
    execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
  }

  it('emits the pushed SHA while preserving the local HEAD', () => {
    const { originDir, repoDir } = initClonePair();
    const output = join(repoDir, 'github-output.txt');
    try {
      seedRepoWithPendingSlice(repoDir);
      const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf-8' }).trim();

      runScript(repoDir, 'data/jobs/by-crawler/a.json', output);

      const pushed = execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { cwd: repoDir, encoding: 'utf-8' })
        .split(/\s+/)[0];
      expect(readFileSync(output, 'utf-8')).toBe(`has_changes=true\nfinal_commit=${pushed}\n`);
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf-8' }).trim()).toBe(headBefore);
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('does not emit final_commit for a no-op or sequential soft push contention', () => {
    const { originDir, repoDir } = initClonePair();
    const output = join(repoDir, 'github-output.txt');
    const contention = ' ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs\n';
    try {
      seedRepoWithPendingSlice(repoDir);
      execFileSync('git', ['checkout', '--', 'data/jobs/by-crawler/a.json'], { cwd: repoDir });

      runScript(repoDir, 'data/jobs/by-crawler/a.json', output);
      expect(readFileSync(output, 'utf-8')).toBe('has_changes=false\n');

      writeFileSync(output, '');
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/a.json'), '[{"id":"a1"}]\n');
      const result = runScriptWithPushShim(repoDir, undefined, contention, output);
      expect(result.status).toBe(0);
      expect(readFileSync(output, 'utf-8')).not.toContain('final_commit=');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('exits 42 when retries are exhausted by a genuine ref rejection/race', () => {
    const { originDir, repoDir } = initClonePair();
    try {
      seedRepoWithPendingSlice(repoDir);
      const result = runScriptWithPushShim(
        repoDir,
        'data/jobs/by-crawler/a.json',
        'To https://github.com/example/repo.git\n' +
          ' ! [rejected]        main -> main (fetch first)\n' +
          "error: failed to push some refs to 'https://github.com/example/repo.git'\n" +
          'hint: Updates were rejected because the remote contains work that you do not have locally.\n',
      );
      expect(result.status).toBe(42);
      expect(`${result.stdout}${result.stderr}`).toContain('contention loss');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('exits 1 (NOT 42) when retries are exhausted by a non-contention failure (outage/auth)', () => {
    const { originDir, repoDir } = initClonePair();
    try {
      seedRepoWithPendingSlice(repoDir);
      const result = runScriptWithPushShim(
        repoDir,
        'data/jobs/by-crawler/a.json',
        "fatal: unable to access 'https://github.com/example/repo.git/': Could not resolve host: github.com\n",
      );
      expect(result.status).toBe(1);
      expect(`${result.stdout}${result.stderr}`).toContain('NOT a ref rejection/race');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  // A ruleset decline (GH013) is neither contention nor a transient failure:
  // the identity/commit is refused on every attempt, so the loop stops at the
  // first one with exit 1 — never 42, which the grouped workflows absorb as
  // "self-heals next run". recover-prev-slugs run 36759949398 spent 14
  // attempts (~11 min) on the identical GH013 before this.
  const GH013_OUTPUT =
    'remote: error: GH013: Repository rule violations found for refs/heads/main.\n' +
    'remote: Review all repository rules at https://github.com/example/repo/rules?ref=refs%2Fheads%2Fmain\n' +
    'remote: \n' +
    'remote: - Required status check "vitest (unit + integration)" is expected.\n' +
    'remote: \n' +
    'To https://github.com/example/repo.git\n' +
    ' ! [remote rejected]   HEAD -> main (push declined due to repository rule violations)\n' +
    "error: failed to push some refs to 'https://github.com/example/repo.git'\n";

  for (const [label, sliceFile] of [
    ['grouped-isolated', 'data/jobs/by-crawler/a.json'],
    ['sequential', undefined],
  ] as const) {
    it(`${label}: exits 1 on the FIRST GH013 instead of retrying it as a race`, () => {
      const { originDir, repoDir } = initClonePair();
      try {
        seedRepoWithPendingSlice(repoDir);
        const result = runScriptWithPushShim(repoDir, sliceFile, GH013_OUTPUT, '', '5');
        const output = `${result.stdout}${result.stderr}`;
        expect(result.status, output).toBe(1);
        expect(result.pushes).toBe(1);
        expect(output).toContain('declined by a repository rule (GH013/GH006)');
        expect(output).not.toContain('Push rejected (attempt');
      } finally {
        rmSync(originDir, { recursive: true, force: true });
        rmSync(repoDir, { recursive: true, force: true });
      }
    });
  }
});

describe('git-commit-data.sh locale translation protection', () => {
  it('protects missing locale slots when the remote slice is otherwise unchanged', () => {
    const fixtureDir = resolve(ROOT, 'tests/fixtures/reflag-churn');
    const fixture = JSON.parse(readFileSync(join(fixtureDir, 'base.json'), 'utf8'));
    const realWaveJob = fixture.jobs.find((job: { id: string }) => job.id === 'coop-wave-a4485183');
    const base = { crawlerKey: 'reflag-churn-fixture', jobs: [realWaveJob] };
    const remote = structuredClone(base);
    const local = structuredClone(base);
    local.jobs[0].titleByLocale.de = '';
    local.jobs[0].descriptionByLocale.de = '';
    local.jobs[0].needsRetranslation = true;

    const merged = runEmbeddedMerge(base, remote, local);
    expect(merged.jobs[0]).toMatchObject({
      titleByLocale: { de: 'Sicherheitsbeauftragter (m/w/d)' },
      descriptionByLocale: { de: 'German translation for the security officer posting. This reduced fixture keeps a complete translated description so the merge guard can distinguish a valid remote slot from a short detector finding.' },
    });
    expect(merged.jobs[0]).not.toHaveProperty('needsRetranslation');
  });

  it('restores a valid short remote title when the local slot is empty or missing', () => {
    const fixtureDir = resolve(ROOT, 'tests/fixtures/reflag-churn');
    const fixture = JSON.parse(readFileSync(join(fixtureDir, 'base.json'), 'utf8'));
    const realWaveJob = fixture.jobs.find((job: { id: string }) => job.id === 'coop-wave-a4485183');
    const base = { crawlerKey: 'reflag-churn-fixture', jobs: [structuredClone(realWaveJob)] };
    base.jobs[0].titleByLocale.de = 'HR';
    base.jobs[0].titleByLocale.en = 'HR';
    const remote = structuredClone(base);

    const emptied = structuredClone(base);
    emptied.jobs[0].titleByLocale.de = '';
    delete emptied.jobs[0].titleByLocale.en;
    emptied.jobs[0].needsRetranslation = true;

    const merged = runEmbeddedMerge(base, remote, emptied);
    expect(merged.jobs[0].titleByLocale).toMatchObject({ de: 'HR', en: 'HR' });
  });

  it('does not let a crawler source-copy replace concurrent translated locale slots', () => {
    const { originDir, repoDir } = initClonePair();
    const fixtureDir = resolve(ROOT, 'tests/fixtures/reflag-churn');
    const base = readFileSync(join(fixtureDir, 'base.json'), 'utf8');
    const remote = readFileSync(join(fixtureDir, 'remote.json'), 'utf8');
    const local = readFileSync(join(fixtureDir, 'local.json'), 'utf8');

    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(repoDir, 'data/jobs/by-crawler/reflag-churn-fixture.json'), base);
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed translation fixtures'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      const otherDir = mkdtempSync(join(tmpdir(), 'gcd-locale-other-'));
      try {
        execFileSync('git', ['clone', '-q', originDir, join(otherDir, 'clone')]);
        const otherClone = join(otherDir, 'clone');
        execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: otherClone });
        execFileSync('git', ['config', 'user.name', 'Other'], { cwd: otherClone });
        writeFileSync(join(otherClone, 'data/jobs/by-crawler/reflag-churn-fixture.json'), remote);
        execFileSync('git', ['add', '.'], { cwd: otherClone });
        execFileSync('git', ['commit', '-q', '-m', 'pipeline translations'], { cwd: otherClone });
        execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: otherClone });
      } finally {
        rmSync(otherDir, { recursive: true, force: true });
      }

      writeFileSync(join(repoDir, 'data/jobs/by-crawler/reflag-churn-fixture.json'), local);
      runScript(repoDir, 'data/jobs/by-crawler/reflag-churn-fixture.json');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const merged = JSON.parse(execFileSync(
        'git',
        ['show', 'origin/main:data/jobs/by-crawler/reflag-churn-fixture.json'],
        { cwd: repoDir, encoding: 'utf8' },
      ));
      const byId = new Map(merged.jobs.map((job: { id: string }) => [job.id, job]));

      expect(byId.get('confederazione-ticino-8ca38fa2afae')).toMatchObject({
        titleByLocale: { it: 'Un delegato di salute' },
      });
      expect(byId.get('confederazione-ticino-8ca38fa2afae')).not.toHaveProperty('needsRetranslation');
      expect(byId.get('efg-6210')).toMatchObject({
        titleByLocale: { it: 'Nuovo titolo italiano' },
        descriptionByLocale: { it: 'Nuova descrizione italiana.' },
      });
      expect(byId.get('efg-6210')).not.toHaveProperty('needsRetranslation');
      // A source-copy repair must not clear a marker caused by a different
      // field: the title is repaired, but the genuine description finding keeps
      // the job queued.
      expect(byId.get('clinique-cic-5ea73471cf90')).toMatchObject({
        titleByLocale: { it: 'Assistente per la salute e la cura della comunità (CHS)' },
        descriptionByLocale: { it: 'Descrizione italiana con un rilievo genuino.' },
        needsRetranslation: true,
      });
      // A changed source is outside the protection rule and remains queued for
      // retranslation even when the local crawler supplied source copies.
      expect(byId.get('source-change-guard')).toMatchObject({
        sourceLang: 'en',
        title: 'New English source',
        needsRetranslation: true,
      });
      expect(byId.get('source-change-guard').titleByLocale.it).toBe('New English source');
      // A whitespace-only remote slot is not a translation: nothing to restore,
      // so the local copy and its marker stay.
      expect(byId.get('blank-remote-slot')).toMatchObject({
        titleByLocale: { de: 'Addetto alla logistica' },
        needsRetranslation: true,
      });
      // Without sourceLang and source field in the merge base there is no
      // evidence that the source is unchanged: generic merge, marker kept.
      expect(byId.get('no-base-evidence')).toMatchObject({
        titleByLocale: { de: 'Addetto alla logistica' },
        needsRetranslation: true,
      });
      // Real wave regression reduced from coop-ticino.json: the crawler wrote
      // empty German title/description slots while the remote translation was
      // unchanged. Empty slots are regressions too, not intentional edits.
      expect(byId.get('coop-wave-a4485183')).toMatchObject({
        titleByLocale: { de: 'Sicherheitsbeauftragter (m/w/d)' },
        descriptionByLocale: { de: 'German translation for the security officer posting. This reduced fixture keeps a complete translated description so the merge guard can distinguish a valid remote slot from a short detector finding.' },
      });
      expect(byId.get('coop-wave-a4485183')).not.toHaveProperty('needsRetranslation');
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});

describe('git-commit-data.sh job identity merge guard', () => {
  it('keeps cross-input URL claimants separate when their ids differ', () => {
    const base = [{ url: 'u', id: 'a', previousSlugs: ['old-a'] }];
    const remote = [{ url: 'u', id: 'b', previousSlugs: ['old-b'] }];
    const local: unknown[] = [];

    const merged = runEmbeddedMerge(base, remote, local) as Array<{
      id: string;
      previousSlugs: string[];
    }>;
    const byId = new Map(merged.map((record) => [record.id, record]));

    expect(merged).toHaveLength(2);
    expect(byId.get('a')?.previousSlugs).toEqual(['old-a']);
    expect(byId.get('b')?.previousSlugs).toEqual(['old-b']);
  });

  it('falls back to delta merge when every strict posting key is ambiguous', () => {
    const makeRecord = (index: number, marker = `record-${index}`) => ({
      url: index < 2 ? 'shared-url' : `url-${index}`,
      id: index < 2 ? 'shared-id' : `id-${index}`,
      key: index < 2 ? 'shared-key' : `key-${index}`,
      slug: index < 2 ? 'shared-slug' : `slug-${index}`,
      companyKey: index === 19 ? 'company-18' : `company-${index}`,
      marker,
      previousSlugs: [`old-${index}`],
    });
    const base = Array.from({ length: 20 }, (_, index) => makeRecord(index));
    const remote = base.map((record, index) =>
      index === 0 ? { ...record, marker: 'remote-0' } : record,
    );
    const local = base.map((record, index) =>
      index === 1 ? { ...record, marker: 'local-1' } : record,
    );

    const merged = runEmbeddedMerge(base, remote, local) as Array<{
      previousSlugs: string[];
    }>;

    expect(merged).toHaveLength(20);
    expect(new Set(merged.map((record) => record.previousSlugs[0]))).toEqual(
      new Set(Array.from({ length: 20 }, (_, index) => `old-${index}`)),
    );
  });

  it('does not attach previousSlugs to the wrong claimant when URLs collide', () => {
    const makeJob = (id: string, url: string, previousSlugs: string[] = []) => ({
      id,
      url,
      slug: `current-${id}`,
      previousSlugs,
    });
    const fillerJobs = Array.from({ length: 18 }, (_, index) =>
      makeJob(`filler-${index}`, `https://example.ch/jobs/filler-${index}`),
    );
    const base = [
      makeJob('job-a', 'https://example.ch/jobs/shared-listing'),
      makeJob('job-b', 'https://example.ch/jobs/shared-listing'),
      ...fillerJobs,
    ];
    const remote = [
      makeJob('job-b', 'https://example.ch/jobs/shared-listing'),
      makeJob('job-a', 'https://example.ch/jobs/shared-listing', ['old-a']),
      ...fillerJobs,
    ];
    const local = [
      makeJob('job-a', 'https://example.ch/jobs/shared-listing'),
      makeJob('job-b', 'https://example.ch/jobs/shared-listing', ['old-b']),
      ...fillerJobs,
    ];

    const merged = runEmbeddedMerge(base, remote, local) as Array<{
      id: string;
      previousSlugs: string[];
    }>;
    const byId = new Map(merged.map((record) => [record.id, record]));

    expect(merged).toHaveLength(20);
    expect(byId.get('job-a')?.previousSlugs).toEqual(['old-a']);
    expect(byId.get('job-b')?.previousSlugs).toEqual(['old-b']);
    expect(byId.get('job-a')?.previousSlugs).not.toContain('old-b');
    expect(byId.get('job-b')?.previousSlugs).not.toContain('old-a');

    const reordered = runEmbeddedMerge(base, local, remote) as Array<{
      id: string;
      previousSlugs: string[];
    }>;
    const project = (records: typeof merged) =>
      records
        .sort((left, right) => left.id.localeCompare(right.id))
        .map(({ id, previousSlugs }) => ({ id, previousSlugs }));
    expect(project(reordered)).toEqual(project(merged));
  });
});
