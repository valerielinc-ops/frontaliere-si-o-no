/**
 * #4593 regression test: mineActiveJobs()/mineExpiredJobs()'s "Main slug"
 * (and "Previous slugs") branches used to resolve a job's real cantonCode
 * but apply it to only the `it` locale path, leaving en/de/fr unset. Those
 * empty locales then fell through to a hardcoded-TI last-resort default
 * elsewhere in main(), so tracking entries for non-TI jobs ended up with a
 * correct `it` path but en/de/fr still pointing at the legacy TI board.
 *
 * The fix centralizes locale-filling into `fillMissingLocalePaths`, now used
 * by both mining functions' "Main slug"/"Previous slugs" branches. This test
 * exercises that shared helper (and its `buildLocalePathsForCanton` base)
 * directly — the exact logic both branches call — rather than the full
 * `main()` pipeline, which is unsafe to invoke in a test (it mutates real
 * repo data files by design and has no dependency-injection seam for its
 * `ROOT`-derived paths). The module is guarded so importing it here does not
 * trigger that real pipeline as a side effect (see the
 * `process.argv[1] === fileURLToPath(import.meta.url)` guard around `main()`
 * in mine-all-job-slugs.mjs).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { knownSlugsShardFile, knownSlugsShardIndex } from '../scripts/lib/all-known-job-slugs-store.mjs';
import { writeCompatPaths } from '../scripts/lib/compat-paths-store.mjs';
import {
  buildLocalePathsForCanton,
  buildLocalePathsForJob,
  fillMissingLocalePaths,
  measureSerializedJsonObjectLength,
  mergeMinedSources,
  mineGitRemovedSlugs,
} from '../scripts/mine-all-job-slugs.mjs';

describe('measureSerializedJsonObjectLength', () => {
  it('matches JSON.stringify length without serializing the whole registry', () => {
    const registry = Object.create(null);
    registry['offre-\"café'] = {
      it: '/cerca-lavoro-zurigo/offre-\"café',
      en: '/en/find-jobs-zurich/offer-\nengineer',
      _gitOnly: true,
    };
    registry['second-slug'] = { de: '/de/jobs-im-tessin/second-slug', fr: undefined };
    const expectedLength = JSON.stringify(registry).length;
    Object.defineProperty(registry, 'toJSON', {
      value() {
        throw new Error('must not serialize the complete registry');
      },
    });

    expect(measureSerializedJsonObjectLength(registry)).toBe(expectedLength);
  });

  it('imports with the native Node ESM loader used by deploy prep', () => {
    const moduleUrl = new URL('../scripts/mine-all-job-slugs.mjs', import.meta.url).href;
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '--eval', `await import(${JSON.stringify(moduleUrl)})`],
      { encoding: 'utf8' },
    );

    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
  });
});

describe('mine-all-job-slugs bounded source handling', () => {
  it('streams compat validation and git history instead of capturing the full store or diff', () => {
    const source = fs.readFileSync(new URL('../scripts/mine-all-job-slugs.mjs', import.meta.url), 'utf8');
    expect(source).toContain('forEachCompatPathsStrict(ROOT');
    expect(source).toContain('prepareCompatPathsForTracking(tracking');
    expect(source).toContain("{ name: 'Compat paths', stream: mineCompatPaths }");
    expect(source).toContain('Skipping destructive size pruning because mining was incomplete');
    expect(source).toContain("spawn('git'");
    expect(source).toContain('createInterface({ input: child.stdout');
    expect(source).not.toContain('execSync(');
    expect(source).not.toMatch(/readCompatPathsStrict(?:WithManifestRepair)?\s*\(/);
    const compatSource = source.match(/async function mineCompatPaths\([\s\S]*?\n}\n/);
    expect(compatSource?.[0]).toContain('onSlugPath(slug, locale, p)');
    expect(compatSource?.[0]).not.toMatch(/new (?:Map|Set)\s*\(/);
    expect(compatSource?.[0]).not.toMatch(/\b(?:paths|slugs)\s*=\s*\[\]/);
  });

  it('merges streamed compat paths directly while preserving source precedence and last compat locale path', async () => {
    const primary = new Map([
      ['shared-job-slug', { locales: { it: '/primary/it/' } }],
    ]);
    const result = await mergeMinedSources([
      { name: 'Active jobs', fn: async () => primary },
      {
        name: 'Compat paths',
        stream: async (onPath: (slug: string, locale: string, value: string) => void) => {
          onPath('shared-job-slug', 'it', '/compat/it/');
          onPath('shared-job-slug', 'en', '/en/first/');
          onPath('shared-job-slug', 'en', '/en/last/');
          onPath('compat-only-job', 'fr', '/fr/compat-only/');
          return 4;
        },
      },
    ]);

    expect(result.allSlugs.get('shared-job-slug')?.locales).toEqual({
      it: '/primary/it/',
      en: '/en/last/',
    });
    expect(result.allSlugs.get('compat-only-job')?.locales).toEqual({ fr: '/fr/compat-only/' });
    expect(result.nonGitSourceSlugs).toEqual(new Set(['shared-job-slug', 'compat-only-job']));
    expect(result.highValueSlugs).toEqual(new Set(['shared-job-slug']));
  });

  it('writes a compat-only slug through the CLI without serializing the source mask', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mine-job-slugs-compat-'));
    const repo = fileURLToPath(new URL('../', import.meta.url));
    const script = 'scripts/mine-all-job-slugs.mjs';
    const slug = 'software-engineer-compat-only';
    const compatPath = `/en/find-jobs-ticino/${slug}/`;
    try {
      fs.mkdirSync(path.join(root, 'scripts'));
      fs.mkdirSync(path.join(root, 'data'));
      fs.copyFileSync(path.join(repo, script), path.join(root, script));
      for (const dir of ['scripts/lib', 'build-plugins']) {
        fs.symlinkSync(path.join(repo, dir), path.join(root, dir), 'dir');
      }
      for (const file of ['data/canton-url-slugs.json', 'data/canton-municipalities.json']) {
        fs.copyFileSync(path.join(repo, file), path.join(root, file));
      }
      writeCompatPaths({ paths: [compatPath] }, root);

      const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });

      expect(result.status, result.stderr).toBe(0);
      const output = fs.readFileSync(knownSlugsShardFile(knownSlugsShardIndex(slug), root), 'utf8');
      expect(JSON.parse(output)).toEqual({
        slugs: { [slug]: { ...buildLocalePathsForCanton('TI', slug), en: compatPath } },
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('marks incomplete sources so the caller can avoid destructive pruning', async () => {
    const partialHistory = new Map();
    Object.defineProperty(partialHistory, 'miningIncomplete', { value: true });
    const result = await mergeMinedSources([
      { name: 'Git history (removed slugs)', fn: async () => partialHistory },
    ]);
    expect(result.incompleteSources.has('Git history (removed slugs)')).toBe(true);
  });

  it('keeps git-history read failures explicit for the conservative pruning fallback', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mine-job-slugs-no-git-'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const mined = await mineGitRemovedSlugs({ cwd });
      expect(mined.miningIncomplete).toBe(true);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('Git history mining incomplete'));
    } finally {
      warning.mockRestore();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('mineGitRemovedSlugs — single-commit clone (deploy prep, fetch-depth 1)', () => {
  const roots: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const OLD_SLUG = 'old-warehouse-clerk-lugano';
  const NEW_SLUG = 'new-warehouse-clerk-lugano';

  /** Two commits: the second one replaces OLD_SLUG with NEW_SLUG. */
  function repoWithRename() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mine-single-commit-'));
    roots.push(root);
    const repo = path.join(root, 'repo');
    const slice = path.join(repo, 'data/jobs/by-crawler/example.json');
    fs.mkdirSync(path.dirname(slice), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    for (const slug of [OLD_SLUG, NEW_SLUG]) {
      fs.writeFileSync(slice, `${JSON.stringify({ jobs: [{ slug, slugByLocale: { it: slug } }] }, null, 2)}\n`);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', slug);
    }
    return { root, repo };
  }

  it('returns no slug, without marking the source incomplete, and skips the diff', async () => {
    const { root, repo } = repoWithRename();
    git(root, 'clone', '-q', '--depth', '1', `file://${repo}`, 'shallow');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const mined = await mineGitRemovedSlugs({ cwd: path.join(root, 'shallow') });
    expect(mined.size).toBe(0);
    expect((mined as Map<string, unknown> & { miningIncomplete?: boolean }).miningIncomplete).toBeUndefined();
    expect(log.mock.calls.flat().join('\n')).toContain('single-commit clone');
  });

  it('still mines the removed slug as soon as the clone has two commits', async () => {
    const { root, repo } = repoWithRename();
    git(root, 'clone', '-q', '--depth', '2', `file://${repo}`, 'two');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const mined = await mineGitRemovedSlugs({ cwd: path.join(root, 'two') });
    expect([...mined.keys()]).toEqual([OLD_SLUG]);
    expect(log.mock.calls.flat().join('\n')).not.toContain('single-commit clone');
  });
});

describe('buildLocalePathsForCanton — base resolver (#4593 sanity)', () => {
  it('resolves all 4 locales to a non-TI canton section for a resolvable canton', () => {
    const slug = 'software-engineer-acme-zurich';
    const paths = buildLocalePathsForCanton('ZH', slug);
    expect(paths.it).toContain(slug);
    expect(paths.en).toContain(slug);
    expect(paths.de).toContain(slug);
    expect(paths.fr).toContain(slug);
    // None of the 4 should still be on the legacy Ticino section for a ZH job.
    expect(paths.it).not.toMatch(/ticino|tessin/i);
    expect(paths.en).not.toMatch(/ticino|tessin/i);
    expect(paths.de).not.toMatch(/ticino|tessin/i);
    expect(paths.fr).not.toMatch(/ticino|tessin/i);
  });
});

describe('fillMissingLocalePaths — #4593 fix', () => {
  it('fills ALL 4 locales from cantonCode when the entry starts empty (Main slug branch shape)', () => {
    const slug = 'software-engineer-acme-zurich';
    const entry = { locales: {} };
    fillMissingLocalePaths(entry, 'ZH', slug);

    expect(Object.keys(entry.locales).sort()).toEqual(['de', 'en', 'fr', 'it']);
    for (const l of ['it', 'en', 'de', 'fr'] as const) {
      expect(entry.locales[l], `locale ${l} should not be empty`).toBeTruthy();
      expect(entry.locales[l]).not.toMatch(/ticino|tessin/i);
    }
  });

  it('does NOT overwrite a locale that is already set (preserves fuzzy-matched/explicit paths)', () => {
    const slug = 'software-engineer-acme-zurich';
    const entry = { locales: { it: '/custom-preserved-path/' } };
    fillMissingLocalePaths(entry, 'ZH', slug);

    expect(entry.locales.it).toBe('/custom-preserved-path/');
    expect(entry.locales.en).toBeTruthy();
    expect(entry.locales.de).toBeTruthy();
    expect(entry.locales.fr).toBeTruthy();
  });

  it('reproduces the exact reported symptom being fixed: en/de/fr no longer stuck on TI once cantonCode resolves', () => {
    const slug = 'polymechaniker-acme-luzern';
    const entry = { locales: {} };
    fillMissingLocalePaths(entry, 'LU', slug);

    // Before the fix, only `it` would have been set here, and a caller's
    // last-resort default would have back-filled en/de/fr with
    // buildLocalePathsForCanton('TI', slug) — i.e. the legacy TI board.
    const tiPaths = buildLocalePathsForCanton('TI', slug);
    expect(entry.locales.en).not.toBe(tiPaths.en);
    expect(entry.locales.de).not.toBe(tiPaths.de);
    expect(entry.locales.fr).not.toBe(tiPaths.fr);
  });
});

describe('buildLocalePathsForJob — thin wrapper used by fuzzy-match recovery', () => {
  it('resolves canton from job.canton/job.location and builds all 4 locale paths', () => {
    const job = { canton: 'ZH', location: 'Zürich' };
    const paths = buildLocalePathsForJob(job, 'software-engineer-acme-zurich');
    expect(paths.it).toBeTruthy();
    expect(paths.en).toBeTruthy();
    expect(paths.de).toBeTruthy();
    expect(paths.fr).toBeTruthy();
  });
});
