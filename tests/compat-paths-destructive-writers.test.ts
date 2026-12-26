import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { compatShardIndex, readCompatPathsStrict, writeCompatPaths } from '../scripts/lib/compat-paths-store.mjs';

const ROOT = path.resolve(__dirname, '..');

// These scripts all read the accumulator and then write it back. A forgiving
// read can silently omit a corrupt shard, so each must fail closed before its
// next write. Runtime-only readers intentionally remain on readCompatPaths().
const DESTRUCTIVE_WRITERS = [
  'scripts/discover-404s-via-cloudflare.mjs',
  'scripts/discover-404s-via-inspection.mjs',
  'scripts/ingest-gsc-coverage-404s.ts',
  'scripts/sync-gsc-orphans.mjs',
  'scripts/build-search-cluster-301-map.mjs',
  'scripts/mine-all-job-slugs.mjs',
  'scripts/prune-404-compat-paths.ts',
  'scripts/lib/resolve-404-compat-conflict.mjs',
];

function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('destructive compatibility writers', () => {
  it('use the strict accumulator reader for every read-before-write path', () => {
    for (const relativePath of DESTRUCTIVE_WRITERS) {
      const source = fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
      const code = withoutComments(source);
      if (relativePath === 'scripts/mine-all-job-slugs.mjs') {
        expect(code, relativePath).toContain('forEachCompatPathsStrict');
        expect(code, relativePath).toContain('prepareCompatPathsForTracking');
        expect(code, relativePath).toContain('assertCompatFloor(preparedCompat.previousTotalPaths, preparedCompat.totalPaths');
      } else if ([
        'scripts/discover-404s-via-cloudflare.mjs',
        'scripts/discover-404s-via-inspection.mjs',
        'scripts/prune-404-compat-paths.ts',
        'scripts/build-search-cluster-301-map.mjs',
        'scripts/ingest-gsc-coverage-404s.ts',
        'scripts/sync-gsc-orphans.mjs',
        'scripts/lib/resolve-404-compat-conflict.mjs',
      ].includes(relativePath)) {
        expect(code, relativePath).toContain('prepareCompatPaths');
        expect(withoutComments(fs.readFileSync(path.join(ROOT, 'scripts/lib/compat-paths-store.mjs'), 'utf8')))
          .toContain('store = await forEachCompatPathsStrict');
      } else {
        expect(code, relativePath).toContain('readCompatPathsStrict');
      }
      expect(code, relativePath).not.toMatch(/\breadCompatPaths\s*\(/);
    }
  });

  it('preflights all conflict stages before the resolver writes any shard', () => {
    const source = fs.readFileSync(
      path.join(ROOT, 'scripts/lib/resolve-404-compat-conflict.mjs'),
      'utf8',
    );
    expect(source).toContain('throw new Error(`[resolve-404-compat] ${label} is invalid:');
    expect(source).toContain('for (const entry of expectedMergedShardEntries(shardConflicts))');
    expect(source).toContain('if (conflictSet.has(file))');
    expect(source).toContain('clean shard ${file} differs from its merged index entry');
    expect(source).toContain('despite indexed compatibility shards; refusing a sparse/incomplete merge');
    expect(source).toContain('const previousTotal = previousStoreTotal();');
    expect(source).toContain('assertCompatFloor(previousTotal, finalTotal');
    expect(source).toContain('assertCompatPruneSafety(previousTotal, finalTotal');
    expect(source).toContain('assertCompatPruneFamilySafety(familyTotals, familyRemoved');
    expect(source).toContain('prepared.commit(manifestMeta.lastUpdated, manifestMeta.source, process.cwd());');
    expect(source).toContain('forEachCompatPathsStrict(process.cwd())');
    expect(source).toContain('finalStore.totalPaths !== finalTotal');
    expect(source).toContain('err?.status === 128');
    expect(source).toContain('const stream = baselineStreams[compatShardIndex(route)]');
    expect(source).not.toMatch(/\.push\(\.\.\./);
    expect(source).toContain('const baseline = new Set();');

    const guardOffset = source.indexOf('assertCompatPruneFamilySafety(familyTotals, familyRemoved');
    const writeOffset = source.indexOf('prepared.commit(manifestMeta.lastUpdated, manifestMeta.source, process.cwd());');
    expect(guardOffset).toBeGreaterThanOrEqual(0);
    expect(writeOffset).toBeGreaterThan(guardOffset);
  });

  it('commits a three-way shard union while keeping the local removal and metadata', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-conflict-sharded-'));
    const root = 'data/seo-404-compat';
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    const cohort = Array.from({ length: 200 }, (_, i) => `/jobs/local-${String(i).padStart(3, '0')}/`)
      .filter((route) => compatShardIndex(route) === 0);
    const [removed, keep, upstream, local] = cohort;
    const write = (paths: string[]) => writeCompatPaths({ paths, source: 'fixture', lastUpdated: '2026-12-20' }, dir);

    try {
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'compat-test@example.test');
      git('config', 'user.name', 'compat test');
      write([removed, keep]);
      git('add', root);
      git('commit', '-qm', 'base');
      git('checkout', '-qb', 'local');
      write([keep, local]);
      git('add', root);
      git('commit', '-qm', 'local');
      git('checkout', 'main');
      write([removed, keep, upstream]);
      git('add', root);
      git('commit', '-qm', 'upstream');
      const merge = spawnSync('git', ['-C', dir, 'merge', '--no-edit', '--no-commit', 'local'], { encoding: 'utf8' });
      expect(merge.status).not.toBe(0);

      // Isolate rebase index handling from the separately tested strict prune.
      const bin = path.join(dir, 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const result = spawnSync('node', [
        path.join(ROOT, 'scripts/lib/resolve-404-compat-conflict.mjs'),
      ], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
      expect(result.status, result.stderr).toBe(0);
      expect(git('diff', '--name-only', '--diff-filter=U')).toBe('');
      const snapshot = readCompatPathsStrict(dir);
      expect(new Set(snapshot.paths)).toEqual(new Set([keep, upstream, local]));
      expect(snapshot).toMatchObject({ source: 'fixture', lastUpdated: '2026-12-20' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('counts a legacy staged accumulator before allowing a destructive conflict merge', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-conflict-legacy-'));
    const legacyRelative = 'data/seo-404-compat-paths.json';
    const legacyFile = path.join(dir, legacyRelative);
    const shardDir = path.join(dir, 'data/seo-404-compat');
    const basePaths = Array.from({ length: 200_000 }, (_, i) => `/family-${i}/path/`);
    const upstreamPaths = [...basePaths, '/upstream/path/'];
    const writeLegacy = (paths: string[]) => {
      fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
      fs.writeFileSync(legacyFile, JSON.stringify({
        source: 'test',
        lastUpdated: '2026-10-21T00:00:00.000Z',
        paths,
      }) + '\n');
    };
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });

    try {
      execFileSync('git', ['init', '-q', dir]);
      git('config', 'user.email', 'compat-test@example.test');
      git('config', 'user.name', 'compat test');
      writeLegacy(basePaths);
      git('add', legacyRelative);
      git('commit', '-qm', 'base legacy accumulator');
      const baseCommit = git('rev-parse', 'HEAD').trim();

      git('checkout', '-qb', 'upstream');
      writeLegacy(upstreamPaths);
      git('add', legacyRelative);
      git('commit', '-qm', 'upstream update');

      git('checkout', '-qb', 'local', baseCommit);
      writeLegacy(['/family-0/path/']);
      git('add', legacyRelative);
      git('commit', '-qm', 'local prune');

      const merge = spawnSync('git', [
        '-C', dir,
        '-c', 'merge.conflictStyle=merge',
        'merge', '--no-edit', '--no-commit', '--no-ff', 'upstream',
      ], { encoding: 'utf8' });
      expect(merge.status).not.toBe(0);
      const before = fs.readFileSync(legacyFile, 'utf8');

      const resolved = spawnSync('node', [
        path.join(ROOT, 'scripts/lib/resolve-404-compat-conflict.mjs'),
      ], { cwd: dir, encoding: 'utf8' });
      expect(resolved.status).not.toBe(0);
      expect(`${resolved.stdout}\n${resolved.stderr}`).toMatch(/automatic pruning|floor 150000|200000/i);
      expect(fs.existsSync(shardDir)).toBe(false);
      expect(fs.readFileSync(legacyFile, 'utf8')).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
