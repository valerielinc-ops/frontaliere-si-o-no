// @vitest-environment node
/**
 * Unit tests for the content-addressable cache fingerprint exported by
 * scripts/assemble-jobs-dataset.mjs.
 *
 * These tests validate that:
 *   1. The fingerprint is stable across calls when slice files are unchanged.
 *   2. The fingerprint is INVARIANT under mtime changes (content hashing —
 *      `actions/checkout` resets mtime on every CI run, so an mtime-sensitive
 *      key would always MISS).
 *   3. The fingerprint changes when any slice file's content changes.
 *   4. The fingerprint changes when a new slice file is added.
 *   5. The fingerprint changes when a slice file is removed.
 *
 * The script reads the slice directories relative to its own location
 * (data/jobs/by-crawler, data/jobs/expired/by-crawler,
 * data/jobs-crawler-summaries/by-crawler under the repo root). Since we can't
 * easily redirect those constants, the tests exercise the function in a
 * temp checkout: we copy the script under a tmp dir so its `ROOT` resolves
 * to that tmp dir, then write controlled slice files there.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  utimesSync,
  cpSync,
  existsSync,
  chmodSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const REAL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'assemble-jobs-dataset.mjs');

let tmpRoot;
let tmpScriptUrl;
let computeAssembleInputFingerprint;
let listAssembleCodeClosure;
let computeAssembleCacheKey;
let shouldSkipSlugReconciliation;
let isAssembleCacheManifestValid;
let assembleOutputCacheVersion;
let assembleJobsDataset;
let repairOffensiveExpiredSlices;

beforeAll(async () => {
  // Build a minimal repo-shaped tmp dir so the script's `ROOT = path.resolve(__dirname, '..')`
  // resolves to our sandbox. We need scripts/, data/, and the script's own
  // import dependencies. Easiest: copy the entire scripts/ tree (it's source-only
  // and small) so relative imports inside the script all resolve correctly.
  tmpRoot = mkdtempSync(path.join(tmpdir(), 'assemble-jobs-cache-'));
  mkdirSync(path.join(tmpRoot, 'scripts'), { recursive: true });

  // Copy scripts/ directory recursively so all relative imports work
  cpSync(
    path.join(REPO_ROOT, 'scripts'),
    path.join(tmpRoot, 'scripts'),
    { recursive: true },
  );

  // Transitive imports from the assembler also load shared modules outside
  // scripts/. Mirror just those files and their small
  // data dependencies in the sandbox, or importing the assembler fails.
  mkdirSync(path.join(tmpRoot, 'build-plugins', 'shared'), { recursive: true });
  cpSync(
    path.join(REPO_ROOT, 'build-plugins', 'shared', 'cantonResolvers.mjs'),
    path.join(tmpRoot, 'build-plugins', 'shared', 'cantonResolvers.mjs'),
  );
  cpSync(
    path.join(REPO_ROOT, 'build-plugins', 'shared', 'companyHqAddresses.mjs'),
    path.join(tmpRoot, 'build-plugins', 'shared', 'companyHqAddresses.mjs'),
  );
  for (const file of ['companyProfileSlug.mjs', 'brandCanonicalMap.mjs', 'job-title-normalization.mjs']) {
    cpSync(
      path.join(REPO_ROOT, 'build-plugins', 'shared', file),
      path.join(tmpRoot, 'build-plugins', 'shared', file),
    );
  }
  mkdirSync(path.join(tmpRoot, 'services'), { recursive: true });
  cpSync(
    path.join(REPO_ROOT, 'services', 'employerChannelOrigin.mjs'),
    path.join(tmpRoot, 'services', 'employerChannelOrigin.mjs'),
  );
  const functionsLibDir = path.join(tmpRoot, 'functions', 'src', 'lib');
  mkdirSync(functionsLibDir, { recursive: true });
  cpSync(
    path.join(REPO_ROOT, 'functions', 'package.json'),
    path.join(tmpRoot, 'functions', 'package.json'),
  );
  cpSync(
    path.join(REPO_ROOT, 'functions', 'src', 'lib', 'employerCap.js'),
    path.join(functionsLibDir, 'employerCap.js'),
  );
  const articleSharedDir = path.join(tmpRoot, 'packages', 'articles', 'engine', 'shared');
  mkdirSync(articleSharedDir, { recursive: true });
  cpSync(
    path.join(REPO_ROOT, 'packages', 'articles', 'engine', 'shared', 'htmlMarkup.mjs'),
    path.join(articleSharedDir, 'htmlMarkup.mjs'),
  );
  mkdirSync(path.join(tmpRoot, 'data'), { recursive: true });
  cpSync(
    path.join(REPO_ROOT, 'data', 'canton-url-slugs.json'),
    path.join(tmpRoot, 'data', 'canton-url-slugs.json'),
  );
  cpSync(
    path.join(REPO_ROOT, 'data', 'canton-municipalities.json'),
    path.join(tmpRoot, 'data', 'canton-municipalities.json'),
  );
  cpSync(
    path.join(REPO_ROOT, 'data', 'swiss-locality-postal-codes.json'),
    path.join(tmpRoot, 'data', 'swiss-locality-postal-codes.json'),
  );
  cpSync(
    path.join(REPO_ROOT, 'data', 'swiss-postal-code-index.json'),
    path.join(tmpRoot, 'data', 'swiss-postal-code-index.json'),
  );

  // Pre-create empty slice directories so existsSync passes
  mkdirSync(path.join(tmpRoot, 'data', 'jobs', 'by-crawler'), { recursive: true });
  mkdirSync(path.join(tmpRoot, 'data', 'jobs', 'expired', 'by-crawler'), { recursive: true });
  mkdirSync(path.join(tmpRoot, 'data', 'jobs-crawler-summaries', 'by-crawler'), { recursive: true });

  tmpScriptUrl = pathToFileURL(path.join(tmpRoot, 'scripts', 'assemble-jobs-dataset.mjs')).href;
  const mod = await import(tmpScriptUrl);
  computeAssembleInputFingerprint = mod.computeAssembleInputFingerprint;
  listAssembleCodeClosure = mod.listAssembleCodeClosure;
  computeAssembleCacheKey = mod.computeAssembleCacheKey;
  shouldSkipSlugReconciliation = mod.shouldSkipSlugReconciliation;
  isAssembleCacheManifestValid = mod.isAssembleCacheManifestValid;
  assembleOutputCacheVersion = mod.ASSEMBLE_OUTPUT_CACHE_VERSION;
  assembleJobsDataset = mod.assembleJobsDataset;
  repairOffensiveExpiredSlices = mod.repairOffensiveExpiredSlices;
});

afterAll(() => {
  if (tmpRoot && existsSync(tmpRoot)) {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

function writeSlice(relPath, contents) {
  const abs = path.join(tmpRoot, relPath);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, contents, 'utf8');
  return abs;
}

describe('daily statistics on an assembly cache hit', () => {
  it.each([false, true])('preserves the daily output contract with withStats=%s', async (withStats) => {
    const options = { withStats, withSummaries: false, projectionOnly: true };
    const first = new Date();
    first.setUTCHours(12, 0, 0, 0);
    const second = new Date(first);
    second.setUTCDate(second.getUTCDate() + 1);
    const day = second.toISOString().slice(0, 10); // UTC noon is the same calendar date in Zurich.
    const statsPaths = ['data/jobs-stats.json', 'public/data/jobs-stats.json'];
    const jobs = '[{"id":"sample-1","title":"Sample mechanic","company":"Sample SA","location":"Lugano"}]';
    const jobsPath = writeSlice('data/jobs.json', jobs);
    writeSlice('data/jobs-meta.json', '{}');
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      if (!withStats) {
        for (const file of statsPaths) writeSlice(file, '{"sentinel":true}');
      }
      vi.setSystemTime(first);
      await assembleJobsDataset(options);
      expect(logs.mock.calls.flat().join('\n')).toContain('assemble-jobs cache MISS');
      if (withStats) {
        for (const file of statsPaths) {
          expect(JSON.parse(readFileSync(path.join(tmpRoot, file), 'utf8')).generatedAt).toBe(first.toISOString());
        }
      }

      rmSync(jobsPath);
      logs.mockClear();
      vi.setSystemTime(second);
      await assembleJobsDataset(options);
      expect(logs.mock.calls.flat().join('\n')).toContain('assemble-jobs cache HIT');
      expect(readFileSync(jobsPath, 'utf8')).toBe(jobs);
      for (const file of statsPaths) {
        const bytes = readFileSync(path.join(tmpRoot, file), 'utf8');
        if (withStats) {
          const stats = JSON.parse(bytes);
          expect(stats.totals.activeJobs).toBe(1);
          expect(stats.generatedAt).toBe(second.toISOString());
          expect(stats.history).toEqual(expect.arrayContaining([expect.objectContaining({ date: day })]));
        } else {
          expect(bytes).toBe('{"sentinel":true}');
        }
      }
      expect(existsSync(path.join(tmpRoot, 'data', 'jobs-stats-history', day + '.json'))).toBe(withStats);
    } finally {
      vi.useRealTimers();
      logs.mockRestore();
      for (const file of [
        ...statsPaths, 'data/jobs.json', 'data/jobs-meta.json', 'data/jobs-keys-snapshot.json',
        'data/jobs-stats-history', 'public/data/jobs.json',
      ]) rmSync(path.join(tmpRoot, file), { recursive: true, force: true });
    }
  });
});

describe('computeAssembleInputFingerprint', () => {
  it('returns the full deterministic SHA-256 fingerprint', () => {
    const fp = computeAssembleInputFingerprint();
    expect(typeof fp).toBe('string');
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is stable across calls when slice files are unchanged', () => {
    writeSlice('data/jobs/by-crawler/test-a.json', '{"a":1}');
    writeSlice('data/jobs/by-crawler/test-b.json', '{"b":2}');
    const fp1 = computeAssembleInputFingerprint();
    const fp2 = computeAssembleInputFingerprint();
    expect(fp1).toEqual(fp2);
  });

  it('is INVARIANT under mtime changes (content hashing survives checkout mtime reset)', () => {
    const filePath = writeSlice('data/jobs/by-crawler/test-mtime.json', '{"x":1}');
    const fpBefore = computeAssembleInputFingerprint();
    // Bump mtime by 10 seconds in the future — simulates `actions/checkout`
    // rewriting mtimes to checkout time on every CI run.
    const future = new Date(Date.now() + 10_000);
    utimesSync(filePath, future, future);
    const fpAfter = computeAssembleInputFingerprint();
    expect(fpAfter).toEqual(fpBefore);
  });

  it('changes when a slice file content changes (same length)', () => {
    writeSlice('data/jobs/by-crawler/test-content.json', '{"y":1}');
    const fpBefore = computeAssembleInputFingerprint();
    writeSlice('data/jobs/by-crawler/test-content.json', '{"y":2}');
    const fpAfter = computeAssembleInputFingerprint();
    expect(fpAfter).not.toEqual(fpBefore);
  });

  it('changes when a slice file size changes', () => {
    writeSlice('data/jobs/by-crawler/test-size.json', '{"y":1}');
    const fpBefore = computeAssembleInputFingerprint();
    writeSlice('data/jobs/by-crawler/test-size.json', '{"y":1,"z":2}');
    const fpAfter = computeAssembleInputFingerprint();
    expect(fpAfter).not.toEqual(fpBefore);
  });

  it('changes when a new slice file is added', () => {
    const fpBefore = computeAssembleInputFingerprint();
    writeSlice('data/jobs-crawler-summaries/by-crawler/test-new.json', '{"k":"v"}');
    const fpAfter = computeAssembleInputFingerprint();
    expect(fpAfter).not.toEqual(fpBefore);
  });

  it('changes when a slice file is removed', () => {
    const filePath = writeSlice('data/jobs/expired/by-crawler/test-rm.json', '{"e":1}');
    const fpBefore = computeAssembleInputFingerprint();
    rmSync(filePath);
    const fpAfter = computeAssembleInputFingerprint();
    expect(fpAfter).not.toEqual(fpBefore);
  });

  it('ignores non-.json files in the slice directories', () => {
    const fpBefore = computeAssembleInputFingerprint();
    writeSlice('data/jobs/by-crawler/README.md', 'ignore me');
    writeSlice('data/jobs/by-crawler/.gitkeep', '');
    const fpAfter = computeAssembleInputFingerprint();
    expect(fpAfter).toEqual(fpBefore);
  });

  it('ignores cache and cleanup-orphan JSON files in every input directory', () => {
    const fpBefore = computeAssembleInputFingerprint();
    for (const dir of [
      'data/jobs/by-crawler',
      'data/jobs/expired/by-crawler',
      'data/jobs-crawler-summaries/by-crawler',
    ]) {
      writeSlice(`${dir}/fingerprint-locale-cache.json`, '{"decoy":true}');
      writeSlice(`${dir}/fingerprint.json.cleanup-tmp.json`, '{"decoy":true}');
    }
    const fpAfter = computeAssembleInputFingerprint();
    expect(fpAfter).toEqual(fpBefore);
  });
});

// The send-* workflows mail the restored data/jobs.json to subscribers: a key
// that ignored the assembler's own code or its aux data files would replay the
// output of the previous assembler after a merged fix, until the next slice
// commit. These pin that every such input moves the key.
describe('computeAssembleInputFingerprint — non-slice inputs', () => {
  it('changes when a module of the local import closure changes', () => {
    const lib = path.join(tmpRoot, 'scripts', 'lib', 'compare-expired-at.mjs');
    // realpath: on macOS tmpdir() is /var/… while module URLs resolve to /private/var/….
    expect(listAssembleCodeClosure()).toContain(realpathSync(lib));
    const fpBefore = computeAssembleInputFingerprint();
    writeFileSync(lib, `${readFileSync(lib, 'utf8')}\n// touched\n`, 'utf8');
    expect(computeAssembleInputFingerprint()).not.toEqual(fpBefore);
  });

  it('changes when an aux data input changes, appears or disappears', () => {
    const fp0 = computeAssembleInputFingerprint();
    writeSlice('data/job-canton-pins.json', '{"a":"TI"}');
    const fp1 = computeAssembleInputFingerprint();
    writeSlice('data/job-canton-pins.json', '{"a":"GR"}');
    const fp2 = computeAssembleInputFingerprint();
    rmSync(path.join(tmpRoot, 'data', 'job-canton-pins.json'));
    const fp3 = computeAssembleInputFingerprint();
    expect(new Set([fp0, fp1, fp2]).size).toBe(3);
    expect(fp3).toEqual(fp0);
  });

  it('changes when GSC slug evidence changes, appears or disappears', () => {
    const fixtures = [
      ['data/gsc-job-urls.json', '["https://frontaliereticino.ch/lavoro/indexed-job/"]'],
      ['data/gsc-orphan-job-slugs.json', '["indexed-job"]'],
    ];
    for (const [rel, updated] of fixtures) {
      const fp0 = computeAssembleInputFingerprint();
      writeSlice(rel, '[]');
      const fp1 = computeAssembleInputFingerprint();
      writeSlice(rel, updated);
      const fp2 = computeAssembleInputFingerprint();
      rmSync(path.join(tmpRoot, rel));
      const fp3 = computeAssembleInputFingerprint();

      expect(new Set([fp0, fp1, fp2]).size).toBe(3);
      expect(fp3).toEqual(fp0);
    }
  });

  it('changes when a file inside an aux data DIRECTORY changes', () => {
    writeSlice('data/orphan-enriched-data/part-00.json', '[]');
    const fpBefore = computeAssembleInputFingerprint();
    writeSlice('data/orphan-enriched-data/part-00.json', '[{"slug":"x"}]');
    expect(computeAssembleInputFingerprint()).not.toEqual(fpBefore);
  });

  it('changes when package-lock.json changes (npm dependencies)', () => {
    writeSlice('package-lock.json', '{"lockfileVersion":3}');
    const fpBefore = computeAssembleInputFingerprint();
    writeSlice('package-lock.json', '{"lockfileVersion":3,"x":1}');
    expect(computeAssembleInputFingerprint()).not.toEqual(fpBefore);
  });

  it('follows dynamic imports and worker entry points', () => {
    const closure = listAssembleCodeClosure();
    const root = realpathSync(tmpRoot);
    expect(closure).toContain(path.join(root, 'scripts', 'reconcile-job-slugs.mjs'));
    expect(closure).toContain(path.join(root, 'scripts', 'lib', 'parse-job-slices-worker.mjs'));
  });

  it('keys the run mode so a projection, --no-summaries, --active-only, or --stats snapshot is never restored for a default run', () => {
    const fp = computeAssembleInputFingerprint();
    const previous = process.env.JOBS_SKIP_RECONCILIATION;
    try {
      delete process.env.JOBS_SKIP_RECONCILIATION;
      expect(shouldSkipSlugReconciliation()).toBe(false);
      expect(shouldSkipSlugReconciliation({ projectionOnly: true })).toBe(true);
      expect(computeAssembleCacheKey().cacheKey).toBe(`${fp}_nostats`);
      expect(computeAssembleCacheKey({ withStats: true }).cacheKey).toBe(`${fp}_stats`);
      expect(computeAssembleCacheKey({ withSummaries: false }).cacheKey).toBe(`${fp}_nostats_nosummaries`);
      expect(computeAssembleCacheKey({ withExpired: false }).cacheKey).toBe(`${fp}_nostats_activeonly`);
      expect(computeAssembleCacheKey({ projectionOnly: true }).cacheKey)
        .toBe(`${fp}_nostats_projection_noreconcile`);

      process.env.JOBS_SKIP_RECONCILIATION = '1';
      expect(shouldSkipSlugReconciliation()).toBe(true);
      expect(computeAssembleCacheKey().cacheKey).toBe(`${fp}_nostats_noreconcile`);
    } finally {
      if (previous === undefined) delete process.env.JOBS_SKIP_RECONCILIATION;
      else process.env.JOBS_SKIP_RECONCILIATION = previous;
    }
  });

  it('separates snapshots that include translation-held jobs from publishing snapshots', () => {
    const previous = process.env.JOBS_INCLUDE_TRANSLATION_HELD;
    try {
      process.env.JOBS_INCLUDE_TRANSLATION_HELD = '1';
      const held = computeAssembleCacheKey();
      delete process.env.JOBS_INCLUDE_TRANSLATION_HELD;
      const publishing = computeAssembleCacheKey();

      expect(held.includeTranslationHeld).toBe(true);
      expect(publishing.includeTranslationHeld).toBe(false);
      expect(held.cacheKey).not.toBe(publishing.cacheKey);
      expect(held.cacheKey).toMatch(/_withheld$/);
      expect(publishing.cacheKey).not.toMatch(/_withheld$/);
    } finally {
      if (previous === undefined) delete process.env.JOBS_INCLUDE_TRANSLATION_HELD;
      else process.env.JOBS_INCLUDE_TRANSLATION_HELD = previous;
    }
  });
});

describe('isAssembleCacheManifestValid', () => {
  function snapshotFixture({
    withStats = true,
    withSummaries = true,
    withExpired = true,
    projectionOnly = false,
    snapshotFiles,
  } = {}) {
    const mode = { withStats, withSummaries, withExpired, projectionOnly };
    const { inputFingerprint, cacheKey, includeTranslationHeld } = computeAssembleCacheKey(mode);
    const requiredSnapshotFiles = ['jobs.json', 'jobs-meta.json'];
    if (withExpired) requiredSnapshotFiles.push('expired-jobs.json');
    if (withSummaries) requiredSnapshotFiles.push('jobs-crawler-summaries.json');
    if (withStats) requiredSnapshotFiles.push('jobs-stats.json');
    const allowedSnapshotFiles = withSummaries
      ? requiredSnapshotFiles
      : [...requiredSnapshotFiles, 'jobs-crawler-summaries.json'];
    const files = snapshotFiles ?? requiredSnapshotFiles;
    const expected = {
      inputFingerprint,
      cacheKey,
      includeTranslationHeld,
      ...mode,
      requiredSnapshotFiles,
      allowedSnapshotFiles,
    };
    const manifest = {
      ...mode,
      inputFingerprint,
      cacheKey,
      outputCacheVersion: assembleOutputCacheVersion,
      nodeMajor: process.versions.node.split('.')[0],
      includeTranslationHeld,
      snapshotFiles: files,
      fileCount: files.length,
      snapshotAt: new Date().toISOString(),
    };
    return { manifest, expected };
  }

  it('accepts a complete manifest for the exact inputs, output version and mode', () => {
    const { manifest, expected } = snapshotFixture();
    expect(isAssembleCacheManifestValid(manifest, expected)).toBe(true);
    const { projectionOnly: _legacyMissing, ...legacyFullManifest } = manifest;
    expect(isAssembleCacheManifestValid(legacyFullManifest, expected)).toBe(true);
  });

  it('rejects a manifest from the other translation-held projection', () => {
    const { manifest, expected } = snapshotFixture();
    expect(isAssembleCacheManifestValid({
      ...manifest,
      includeTranslationHeld: !manifest.includeTranslationHeld,
    }, expected)).toBe(false);
  });

  it.each([
    ['input fingerprint', { inputFingerprint: 'f'.repeat(64) }],
    ['cache key', { cacheKey: 'different-key' }],
    ['assembler output version', { outputCacheVersion: 'older-output-version' }],
    ['Node major', { nodeMajor: String(Number(process.versions.node.split('.')[0]) + 1) }],
    ['run mode', { withStats: false }],
    ['snapshot file count', { fileCount: 4 }],
  ])('rejects a manifest with a mismatched %s', (_field, patch) => {
    const { manifest: baseline, expected } = snapshotFixture();
    const manifest = { ...baseline, ...patch };
    expect(isAssembleCacheManifestValid(manifest, expected)).toBe(false);
  });

  it('allows a missing prior summary only when summaries are not requested', () => {
    const missingSummary = snapshotFixture({ withSummaries: false, withExpired: false, withStats: false });
    expect(isAssembleCacheManifestValid(missingSummary.manifest, missingSummary.expected)).toBe(true);
    expect(missingSummary.manifest.snapshotFiles).toEqual(['jobs.json', 'jobs-meta.json']);

    const optionalSummary = snapshotFixture({
      withSummaries: false,
      withExpired: false,
      withStats: false,
      snapshotFiles: ['jobs.json', 'jobs-meta.json', 'jobs-crawler-summaries.json'],
    });
    expect(isAssembleCacheManifestValid(optionalSummary.manifest, optionalSummary.expected)).toBe(true);

    const missingRequiredSummary = snapshotFixture({
      snapshotFiles: ['jobs.json', 'jobs-meta.json', 'expired-jobs.json', 'jobs-stats.json'],
    });
    expect(isAssembleCacheManifestValid(missingRequiredSummary.manifest, missingRequiredSummary.expected)).toBe(false);
  });

  it('rejects missing, malformed and partial manifest values', () => {
    const { expected, manifest } = snapshotFixture();
    expect(isAssembleCacheManifestValid(null, expected)).toBe(false);
    expect(isAssembleCacheManifestValid([], expected)).toBe(false);
    expect(isAssembleCacheManifestValid({ ...manifest, fileCount: 4.5 }, expected)).toBe(false);
    expect(isAssembleCacheManifestValid({ ...manifest, snapshotFiles: ['jobs.json', 'unknown.json'] }, expected)).toBe(false);
  });
});

// K7c: the cache restores the assembled aggregates but not the expired slices
// that a full run repaired in place; the deploy ships those slices to the
// soft-landing pages and `sitemap-jobs-expired-*`. Fixtures are invented and
// follow the shape of the K7b cases (harmless source title, bad translation).
describe('offensive_repair on expired slices when assemble-jobs hits its cache', () => {
  const SLICE = 'data/jobs/expired/by-crawler/k7c-sample.json';
  const CLEAN_SLICE = 'data/jobs/expired/by-crawler/k7c-clean.json';
  const code = path.join('scripts', 'lib', 'offensive-term-guard.mjs');

  function expiredRecord(overrides = {}) {
    return {
      id: 'k7c-sample-aaaa00000001',
      title: 'Aiuto muratore',
      slug: 'aiuto-muratore-sample-sa-lugano-e09d893f',
      company: 'Sample SA',
      companyKey: 'k7c-sample',
      location: 'Lugano',
      addressLocality: 'Lugano',
      sourceLang: 'it',
      expiredAt: '2026-10-01T00:00:00.000Z',
      titleByLocale: { it: 'Aiuto muratore', en: 'Murder aid', de: 'Mordbeihilfe', fr: 'Aide au meurtre' },
      slugByLocale: {
        it: 'aiuto-muratore-sample-sa-lugano-e09d893f',
        en: 'murder-aid-sample-sa-lugano-ee236903',
        de: 'mordbeihilfe-sample-sa-lugano-45708d8b',
        fr: 'aide-au-meurtre-sample-sa-lugano-06f025bc',
      },
      ...overrides,
    };
  }

  function seedExpiredSlices() {
    writeSlice(SLICE, JSON.stringify([expiredRecord()]));
    writeSlice(CLEAN_SLICE, JSON.stringify([expiredRecord({
      id: 'k7c-clean-aaaa00000002',
      slug: 'customer-analytics-officer-sample-sa-lugano',
      title: 'Customer Analytics Officer',
      titleByLocale: { it: 'Customer Analytics Officer', en: 'Customer Analytics Officer' },
      slugByLocale: { it: 'customer-analytics-officer-sample-sa-lugano', en: 'customer-analytics-officer-sample-sa-lugano' },
    })]));
  }

  function seedCache() {
    const { inputFingerprint, cacheKey, includeTranslationHeld } = computeAssembleCacheKey({});
    const dir = path.join(tmpRoot, '.cache', 'assemble-jobs', cacheKey);
    mkdirSync(dir, { recursive: true });
    const files = ['jobs.json', 'jobs-meta.json', 'expired-jobs.json', 'jobs-crawler-summaries.json'];
    for (const name of files) writeFileSync(path.join(dir, name), name === 'jobs-meta.json' ? '{}' : '[]', 'utf8');
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      inputFingerprint,
      cacheKey,
      outputCacheVersion: assembleOutputCacheVersion,
      nodeMajor: process.versions.node.split('.')[0],
      includeTranslationHeld,
      withStats: false,
      withSummaries: true,
      withExpired: true,
      projectionOnly: false,
      snapshotFiles: files,
      offensiveRepair: { records: 7, slugs: 11 },
      fileCount: files.length,
    }), 'utf8');
  }

  function cleanup() {
    for (const rel of [SLICE, CLEAN_SLICE, '.cache', 'data/jobs.json', 'data/jobs-meta.json', 'data/expired-jobs.json', 'data/jobs-crawler-summaries.json', 'public']) {
      rmSync(path.join(tmpRoot, rel), { recursive: true, force: true });
    }
  }

  it('repairs a stale expired slice, with a one-hop redirect from every old slug', () => {
    seedExpiredSlices();
    try {
      const cleanBefore = readFileSync(path.join(tmpRoot, CLEAN_SLICE), 'utf8');
      const result = repairOffensiveExpiredSlices();
      expect(result).toMatchObject({ slices: 1, records: 1, slugs: 3 });
      const [job] = JSON.parse(readFileSync(path.join(tmpRoot, SLICE), 'utf8'));
      for (const locale of ['en', 'de', 'fr']) {
        expect(job.slugByLocale[locale]).toBe('aiuto-muratore-sample-sa-lugano-e09d893f');
        expect(job.previousSlugsByLocale[locale]).not.toContain(job.slugByLocale[locale]);
      }
      expect(job.previousSlugsByLocale.en).toContain('murder-aid-sample-sa-lugano-ee236903');
      expect(job.previousSlugsByLocale.de).toContain('mordbeihilfe-sample-sa-lugano-45708d8b');
      expect(job.previousSlugsByLocale.fr).toContain('aide-au-meurtre-sample-sa-lugano-06f025bc');
      // a clean slice is left byte-identical, and a second pass is a no-op
      expect(readFileSync(path.join(tmpRoot, CLEAN_SLICE), 'utf8')).toBe(cleanBefore);
      expect(repairOffensiveExpiredSlices()).toMatchObject({ slices: 0, records: 0, slugs: 0 });
    } finally {
      cleanup();
    }
  });

  it('a cache HIT repairs the expired slices and prints the offensive_repair line', async () => {
    seedExpiredSlices();
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args.join(' ')); });
    try {
      seedCache();

      await assembleJobsDataset();

      const out = logs.join('\n');
      expect(out).toContain('assemble-jobs cache HIT');
      expect(out).toContain('offensive_repair (cache hit, expired slices): 1 records, 3 slugs in 1 slices');
      expect(out).toContain('offensive_repair: 7 records, 11 slugs');
      const [job] = JSON.parse(readFileSync(path.join(tmpRoot, SLICE), 'utf8'));
      expect(job.slugByLocale.fr).toBe('aiuto-muratore-sample-sa-lugano-e09d893f');
      expect(job.previousSlugsByLocale.fr).toContain('aide-au-meurtre-sample-sa-lugano-06f025bc');
    } finally {
      logSpy.mockRestore();
      cleanup();
    }
  });

  it('a write failure on an expired slice during a cache HIT rejects assembleJobsDataset', async () => {
    seedExpiredSlices();
    const sliceDir = path.dirname(path.join(tmpRoot, SLICE));
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      seedCache();
      // A read-only directory makes the atomic rewrite of the slice fail.
      chmodSync(sliceDir, 0o555);
      let writable = true;
      try { writeFileSync(path.join(sliceDir, '.probe'), ''); rmSync(path.join(sliceDir, '.probe')); } catch { writable = false; }
      if (writable) return; // running as root: permissions cannot be enforced
      await expect(assembleJobsDataset()).rejects.toThrow(/offensive_repair: cannot persist expired slice k7c-sample\.json/);
      // nothing was published: the slice still carries the old slug
      const [job] = JSON.parse(readFileSync(path.join(tmpRoot, SLICE), 'utf8'));
      expect(job.slugByLocale.fr).toBe('aide-au-meurtre-sample-sa-lugano-06f025bc');
    } finally {
      chmodSync(sliceDir, 0o755);
      logSpy.mockRestore();
      warnSpy.mockRestore();
      cleanup();
    }
  });

  it('an unreadable expired slice during a cache HIT rejects instead of being skipped', async () => {
    seedExpiredSlices();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      seedCache();
      await expect(assembleJobsDataset()).resolves.toBeUndefined();
      writeSlice(SLICE, '{ not json');
      expect(() => repairOffensiveExpiredSlices()).toThrow(/k7c-sample\.json is unreadable or not an array/);
    } finally {
      logSpy.mockRestore();
      cleanup();
    }
  });

  it('is idempotent: a second pass changes no byte and a second HIT prints no new repair', async () => {
    seedExpiredSlices();
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args.join(' ')); });
    try {
      seedCache();
      await assembleJobsDataset();
      const afterFirst = readFileSync(path.join(tmpRoot, SLICE), 'utf8');
      expect(repairOffensiveExpiredSlices()).toMatchObject({ slices: 0, records: 0, slugs: 0 });
      expect(readFileSync(path.join(tmpRoot, SLICE), 'utf8')).toBe(afterFirst);
      // The repair changed the slice bytes after the key was computed, so the
      // key of the NEXT process differs: seed that cache and hit it again.
      logs.length = 0;
      seedCache();
      await assembleJobsDataset();
      const out = logs.join('\n');
      expect(out).toContain('assemble-jobs cache HIT');
      expect(out).not.toContain('offensive_repair (cache hit, expired slices)');
      expect(readFileSync(path.join(tmpRoot, SLICE), 'utf8')).toBe(afterFirst);
    } finally {
      logSpy.mockRestore();
      cleanup();
    }
  });

  it('the cache key moves when the repair logic changes', () => {
    const guard = path.join(tmpRoot, code);
    expect(listAssembleCodeClosure()).toContain(realpathSync(guard));
    const original = readFileSync(guard, 'utf8');
    const before = computeAssembleCacheKey({}).cacheKey;
    try {
      writeFileSync(guard, `${original}\n// touched\n`, 'utf8');
      expect(computeAssembleCacheKey({}).cacheKey).not.toEqual(before);
    } finally {
      writeFileSync(guard, original, 'utf8');
    }
    expect(computeAssembleCacheKey({}).cacheKey).toEqual(before);
  });
});
