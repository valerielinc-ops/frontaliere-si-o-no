// @vitest-environment node
/**
 * `scripts/lib/prefetch-missing-blobs.sh`: every blob of `<rev>:<path>` that a blobless clone lacks
 * arrives in ONE request. Without it `git archive` asks the promisor once per blob (729 crawler
 * slices: 446 s and 729 packs on a Cloud Run job, 2026-12-14).
 */
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, '../scripts/lib/prefetch-missing-blobs.sh');
const EXTRACT = resolve(import.meta.dirname, '../scripts/lib/extract-tree-paths.sh');
const BASH_BIN = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash'].find(existsSync) ?? 'bash';
const SLICES = 12;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'prefetch-blobs-'));
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  const runner = join(root, 'runner');
  execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', origin]);
  git(origin, 'config', 'uploadpack.allowFilter', 'true');
  git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  execFileSync('git', ['clone', '-q', origin, seed]);
  git(seed, 'config', 'user.email', 'test@example.com');
  git(seed, 'config', 'user.name', 'Test');
  mkdirSync(join(seed, 'data/jobs/by-crawler'), { recursive: true });
  for (let index = 0; index < SLICES; index += 1) {
    writeFileSync(join(seed, `data/jobs/by-crawler/s${index}.json`), `${JSON.stringify([{ id: `s${index}`, pad: 'x'.repeat(500 + index) }])}\n`);
  }
  // `git archive` reads the .gitattributes of every directory above the path; a blobless clone lacks them too.
  writeFileSync(join(seed, '.gitattributes'), '*.json text eol=lf\n');
  writeFileSync(join(seed, 'data/.gitattributes'), '*.json -diff\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'seed');
  git(seed, 'push', '-q', 'origin', 'HEAD:main');
  execFileSync('git', ['clone', '-q', '--depth=1', '--filter=blob:none', '--no-checkout', '--branch', 'main', `file://${origin}`, runner]);
  return { root, runner };
}

const missing = (repo: string, rev: string) => git(repo, 'rev-list', '--objects', '--missing=print', `${rev}:data/jobs/by-crawler`)
  .split('\n').filter((line) => line.startsWith('?')).length;

/** Requests towards the remote for objects: promisor fetches that git starts on its own (child_start) and the script's own `git fetch --stdin` (start). */
function blobFetches(trace: string): number {
  if (!existsSync(trace)) return 0;
  return readFileSync(trace, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    .filter((event) => Array.isArray(event.argv) && (event.event === 'child_start' || event.event === 'start')
      && event.argv.includes('fetch') && event.argv.includes('--stdin')).length;
}

const run = (runner: string, trace: string, ...args: string[]) => spawnSync(BASH_BIN, [SCRIPT, ...args], {
  cwd: runner, encoding: 'utf8', env: { ...process.env, GIT_TRACE2_EVENT: trace },
});

describe('prefetch-missing-blobs.sh', () => {
  it('fetches every missing slice in a single request, and the archive then fetches nothing', () => {
    const { root, runner } = fixture();
    try {
      const rev = git(runner, 'rev-parse', 'origin/main');
      expect(missing(runner, rev)).toBe(SLICES);

      const trace = join(root, 'trace-prefetch.json');
      const result = run(runner, trace, rev, 'data/jobs/by-crawler');
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
      expect(result.stdout).toContain(`${SLICES + 2} blobs under data/jobs/by-crawler fetched in one request`);
      expect(blobFetches(trace)).toBe(1);
      expect(missing(runner, rev)).toBe(0);
      // the attribute blobs of the parent directories are local too: archive would otherwise fetch them lazily
      for (const attr of ['.gitattributes', 'data/.gitattributes']) {
        expect(spawnSync('git', ['cat-file', '-e', `${rev}:${attr}`], { cwd: runner, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }).status, attr).toBe(0);
      }

      // Parity: the archive of the prefetched tree is the whole tree, with no further fetch.
      const archiveTrace = join(root, 'trace-archive.json');
      const out = join(root, 'out');
      mkdirSync(out);
      execFileSync(BASH_BIN, ['-c', 'git archive --format=tar "$1" data/jobs/by-crawler | tar -xf - -C "$2"', 'x', rev, out], {
        cwd: runner, env: { ...process.env, GIT_TRACE2_EVENT: archiveTrace },
      });
      expect(blobFetches(archiveTrace)).toBe(0);
      for (let index = 0; index < SLICES; index += 1) {
        expect(JSON.parse(readFileSync(join(out, `data/jobs/by-crawler/s${index}.json`), 'utf8'))[0].id).toBe(`s${index}`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('does nothing when nothing is missing, and when the tree is not in the object store', () => {
    const { root, runner } = fixture();
    try {
      const rev = git(runner, 'rev-parse', 'origin/main');
      expect(run(runner, join(root, 't1.json'), rev, 'data/jobs/by-crawler').status).toBe(0);
      const again = run(runner, join(root, 't2.json'), rev, 'data/jobs/by-crawler');
      expect(again.status).toBe(0);
      expect(again.stdout).toContain('0 blobs missing');
      expect(blobFetches(join(root, 't2.json'))).toBe(0);
      const unknown = run(runner, join(root, 't3.json'), rev, 'data/no-such-dir');
      expect(unknown.status).toBe(0);
      expect(unknown.stdout).toContain('0 blobs missing');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('uses `git fetch --stdin` with no negotiation, never fetch-pack (no https transport) and never a bare `git fetch <oid>`', () => {
    const code = readFileSync(SCRIPT, 'utf8').split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
    expect(code).not.toMatch(/fetch-pack/u);
    expect(code).toContain('fetch.negotiationAlgorithm=noop');
    expect(code).toMatch(/fetch "\$remote"[\s\S]*--filter=blob:none --stdin/u);
  });

  it('extract-tree-paths.sh writes the same files as git archive, after the prefetch, with no further request', () => {
    const { root, runner } = fixture();
    try {
      const rev = git(runner, 'rev-parse', 'origin/main');
      expect(run(runner, join(root, 'trace-prefetch.json'), rev, 'data/jobs/by-crawler').status).toBe(0);

      const extracted = join(root, 'extracted');
      const trace = join(root, 'trace-extract.json');
      const result = spawnSync(BASH_BIN, [EXTRACT, rev, extracted, 'data/jobs/by-crawler'], {
        cwd: runner, encoding: 'utf8', env: { ...process.env, GIT_TRACE2_EVENT: trace, GIT_NO_LAZY_FETCH: '1' },
      });
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
      expect(result.stdout).toContain(`${SLICES} files from`);
      expect(blobFetches(trace)).toBe(0);

      const archived = join(root, 'archived');
      mkdirSync(archived);
      execFileSync(BASH_BIN, ['-c', 'git archive --format=tar "$1" data/jobs/by-crawler | tar -xf - -C "$2"', 'x', rev, archived], { cwd: runner });
      for (let index = 0; index < SLICES; index += 1) {
        const rel = `data/jobs/by-crawler/s${index}.json`;
        expect(readFileSync(join(extracted, rel), 'utf8')).toBe(readFileSync(join(archived, rel), 'utf8'));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('extract-tree-paths.sh takes several paths and leaves everything else out', () => {
    const { root, runner } = fixture();
    try {
      const rev = git(runner, 'rev-parse', 'origin/main');
      expect(run(runner, join(root, 't.json'), rev, 'data/jobs/by-crawler/s1.json', 'data/jobs/by-crawler/s2.json').status).toBe(0);
      const out = join(root, 'out');
      const result = spawnSync(BASH_BIN, [EXTRACT, rev, out, 'data/jobs/by-crawler/s1.json', 'data/jobs/by-crawler/s2.json'], {
        cwd: runner, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
      });
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
      expect(existsSync(join(out, 'data/jobs/by-crawler/s1.json'))).toBe(true);
      expect(existsSync(join(out, 'data/jobs/by-crawler/s2.json'))).toBe(true);
      expect(existsSync(join(out, 'data/jobs/by-crawler/s3.json'))).toBe(false);
      expect(existsSync(join(out, '.gitattributes'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('extract-tree-paths.sh fails closed: a symlink slice, a failing ls-tree and a missing revision all refuse the view', () => {
    const { root, runner } = fixture();
    try {
      const rev = git(runner, 'rev-parse', 'origin/main');
      expect(run(runner, join(root, 't.json'), rev, 'data/jobs/by-crawler').status).toBe(0);

      // a revision that does not exist: ls-tree fails, nothing is accepted and nothing is left half-written
      const out = join(root, 'out-missing');
      const missingRev = spawnSync(BASH_BIN, [EXTRACT, '0'.repeat(40), out, 'data/jobs/by-crawler'], { cwd: runner, encoding: 'utf8' });
      expect(missingRev.status).not.toBe(0);
      expect(missingRev.stderr).toContain('ownership view refused');
      expect(existsSync(join(out, 'data/jobs/by-crawler/s0.json'))).toBe(false);

      // a slice that is a symlink in the tree (git archive used to extract it): refused
      const seed = join(root, 'seed2');
      execFileSync('git', ['clone', '-q', join(root, 'origin.git'), seed]);
      git(seed, 'config', 'user.email', 'test@example.com');
      git(seed, 'config', 'user.name', 'Test');
      execFileSync('ln', ['-s', 's0.json', join(seed, 'data/jobs/by-crawler/linked.json')]);
      git(seed, 'add', '-A');
      git(seed, 'commit', '-q', '-m', 'symlink slice');
      git(seed, 'push', '-q', 'origin', 'HEAD:main');
      git(runner, 'fetch', '-q', 'origin', 'main');
      const linkedRev = git(runner, 'rev-parse', 'origin/main');
      expect(run(runner, join(root, 't2.json'), linkedRev, 'data/jobs/by-crawler').status).toBe(0);
      const linkedOut = join(root, 'out-linked');
      const linked = spawnSync(BASH_BIN, [EXTRACT, linkedRev, linkedOut, 'data/jobs/by-crawler'], { cwd: runner, encoding: 'utf8' });
      expect(linked.status).toBe(4);
      expect(linked.stderr).toContain('data/jobs/by-crawler/linked.json is not a regular file');
      expect(linked.stderr).toContain('ownership view refused');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
