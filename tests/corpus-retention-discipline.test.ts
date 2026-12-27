// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  JOBS_SEO_GCFREED_PROBE_CANDIDATES,
  JOBS_SEO_GCFREED_PROBE_ENV,
  JOBS_SEO_RETENTION_PROBE_CANDIDATES,
  JOBS_SEO_RETENTION_PROBE_ENV,
  extraGcFreedProbeReleases,
  gcFreedProbeLogFields,
  jobsSeoRetentionReleasePlan,
  logGcFreedProbeCheckpoint,
  parseJobsSeoGcFreedProbe,
  parseJobsSeoRetentionProbe,
  selectGcFreedProbeCandidate,
  shouldReleaseJobsSeoRetentionCandidate,
} from '../build-plugins/shared/jobsSeoRetentionProbe';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(__dirname, '..', 'build-plugins');

/**
 * `data/jobs.json` is 329 MB on disk and ~545 MB as a live object graph
 * (measured: the `[profile-mem]` step-change across `employer-profile-pages`
 * in deploy run 31219771845). `loadDataJson`'s cache is module-level and
 * unbounded, so ONE call pins that graph for the rest of the build unless the
 * caller evicts it.
 *
 * That is how #5330's OOM happened. `employerProfilePagesPlugin` had to move
 * ahead of `jobsSeoPagesPlugin` to fix a closeBundle deadlock, and its cached
 * corpus then stayed live across the peak — where `jobsSeoPagesPlugin` parses
 * the SAME file independently. Two copies, +545 MB, `heapUsed` 8200 -> 8719 MB,
 * rss 12.2 GB, exit 134 on a 16 GB runner.
 *
 * The fix released the cache. This test stops the release from being something
 * the next person has to REMEMBER: it derives the rule from the actual plugin
 * order, so it also catches the other half of the trap — a loader that is
 * harmless today only because it happens to run after the peak, and becomes an
 * OOM the moment someone reorders it.
 */

/** The plugin whose closeBundle holds the build's memory peak. */
const PEAK_PLUGIN = 'jobs-seo-pages';

/**
 * Floors. A regex that silently stops matching would turn this whole file into
 * a no-op that reports success — the failure mode these floors exist to catch.
 */
const MIN_LOADER_FILES = 3;

/**
 * Registered plugin names in array order — read from the SOURCE of
 * vite.config.ts, deliberately without calling it.
 *
 * Calling `viteConfig({command:'build'})` instantiates the whole plugin array,
 * and `shared/buildSignals.ts` holds ONE-SHOT module-level promises: several
 * plugins call `resolveXFlushed([])` on their early-return paths. A second
 * instantiation inside the same vitest shard therefore leaves those signals
 * already resolved — empty — for whatever runs next. `build-plugin-order.test.ts`
 * already instantiates the array in this same (dataset-dependent) shard, so
 * this file doing it too was the second one, and the behavioural build tests
 * downstream emitted nothing: 13 failures across the four `cathedral-*` suites,
 * including «No per-canton sector hub emitted» and even the TI-invariance case.
 *
 * Parsing the source gets the same ordering with no side effect at all. The
 * shape is pinned below, so a vite.config.ts that stops matching fails loudly
 * instead of yielding a short list that would silently weaken the invariant.
 */
function pluginNames(): string[] {
  const config = fs.readFileSync(path.resolve(__dirname, '..', 'vite.config.ts'), 'utf8');

  // `import { xPlugin } from './build-plugins/xPlugin';` → factory → file stem.
  const factoryToStem = new Map<string, string>();
  for (const m of config.matchAll(/import\s*\{([^}]+)\}\s*from\s*'\.\/build-plugins\/([A-Za-z0-9_]+)'/g)) {
    for (const raw of m[1].split(',')) {
      const name = raw.replace(/\bas\b[\s\S]*$/, '').trim();
      if (name) factoryToStem.set(name, m[2]);
    }
  }

  // Registration order = the order the factories are CALLED in the array.
  const names: string[] = [];
  for (const m of config.matchAll(/(?<![\w.])([a-z][A-Za-z0-9_]*Plugin)\s*\(/g)) {
    const stem = factoryToStem.get(m[1]);
    if (!stem) continue; // not a build-plugins factory (or an import line)
    const file = path.join(PLUGIN_DIR, `${stem}.ts`);
    if (!fs.existsSync(file)) continue;
    for (const declared of declaredPluginNames(fs.readFileSync(file, 'utf8'))) {
      if (!names.includes(declared)) names.push(declared);
    }
  }
  return names;
}

function declaredPluginNames(source: string): string[] {
  return [...source.matchAll(/name:\s*'([a-z0-9][a-z0-9-]*)'\s*,\s*\r?\n\s*apply:\s*'build'/g)]
    .map((m) => m[1]);
}

function pluginSources(): { file: string; source: string }[] {
  return fs.readdirSync(PLUGIN_DIR)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ file: f, source: fs.readFileSync(path.join(PLUGIN_DIR, f), 'utf8') }));
}

/** Strip comments so a `loadJobsJson` mentioned in prose is not a call site. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, ' ');
}

const CALLS_LOAD = /\bloadJobsJson\s*[<(]/;
const CALLS_RELEASE = /\breleaseJobsJson\s*\(/;

/**
 * Which registered plugin does this file run inside? A file that declares a
 * plugin answers for itself; a helper module (no `name:`/`apply:` pair) is
 * attributed to every plugin file that imports it, one hop — that is how
 * `healthFacilitiesJobsAggregate.ts` is charged to `health-facilities`.
 */
function owningPlugins(file: string, source: string, all: { file: string; source: string }[]): string[] {
  const own = declaredPluginNames(source);
  if (own.length > 0) return own;
  const stem = file.replace(/\.ts$/, '');
  const importers = all.filter((other) =>
    other.file !== file && new RegExp(`from\\s+'\\./${stem}'`).test(other.source));
  return importers.flatMap((imp) => owningPlugins(imp.file, imp.source, all));
}

describe('corpus retention discipline (#5330)', () => {
  const all = pluginSources();
  const order = pluginNames();
  const peakIndex = order.indexOf(PEAK_PLUGIN);

  const loaders = all
    .filter(({ file }) => !file.startsWith('shared/'))
    .filter(({ source }) => CALLS_LOAD.test(stripComments(source)));

  it('still finds the peak plugin and the corpus loaders it guards', () => {
    // Floor on the parse itself: a vite.config.ts whose shape stops matching
    // would yield a short list, and every ordering check below would pass
    // vacuously — the exact no-op-that-reports-success this file exists to
    // avoid.
    // 86 today. The parse counts only files that declare their own
    // `name:`/`apply:'build'` pair, so it is smaller than the instantiated
    // array (~300) — what matters is the RELATIVE order, which matches it
    // exactly for every plugin this file reasons about.
    expect(order.length, 'plugin order parsed from vite.config.ts looks truncated')
      .toBeGreaterThan(60);
    expect(peakIndex, `${PEAK_PLUGIN} is not registered — rename or removal?`).toBeGreaterThan(-1);
    expect(loaders.length, 'loadJobsJson call sites vanished — has the matcher rotted?')
      .toBeGreaterThanOrEqual(MIN_LOADER_FILES);
  });

  it('releases the corpus in every loader that runs BEFORE the memory peak', () => {
    const offenders: string[] = [];

    for (const { file, source } of loaders) {
      const owners = owningPlugins(file, source, all);
      // Unattributable helper: charge it to the earliest possible slot rather
      // than skipping it, so an unmapped loader fails loudly instead of
      // silently earning an exemption.
      const indices = owners.length > 0
        ? owners.map((n) => order.indexOf(n)).filter((i) => i > -1)
        : [0];
      if (indices.length === 0) continue;
      const first = Math.min(...indices);
      if (first >= peakIndex) continue; // loads after the peak — its copy never overlaps

      if (!CALLS_RELEASE.test(stripComments(source))) {
        offenders.push(
          `${file} (runs at index ${first} as ${owners.join('/') || 'unattributed'}, `
          + `before ${PEAK_PLUGIN} at ${peakIndex}) loads data/jobs.json and never calls releaseJobsJson`,
        );
      }
    }

    expect(
      offenders,
      'A plugin registered before the build\'s memory peak pins ~545 MB of corpus for the '
      + 'whole peak, on top of the copy jobs-seo-pages parses itself. That is #5330: exit 134 '
      + 'on a 16 GB runner. Call releaseJobsJson(rootDir) after the last read, or move the '
      + 'plugin after ' + PEAK_PLUGIN + '.',
    ).toEqual([]);
  });

  // After the peak a pinned corpus is not an OOM, but it sits under everything
  // the build still has to emit (+875 MB from health-facilities to the end, run
  // 51275876283). A loader releases it, or hands it to the plugin that does.
  const HANDS_OVER: Record<string, { from: string; to: string; toFile: string }> = {
    'legacyRedirectsPlugin.ts': {
      from: 'legacy-redirects', to: 'job-orphan-bridge', toFile: 'jobOrphanBridgePlugin.ts',
    },
  };

  it('leaves no loader pinning the corpus after the peak', () => {
    const releases = (file: string): boolean => (
      CALLS_RELEASE.test(stripComments(all.find((entry) => entry.file === file)?.source ?? '')));
    expect(loaders.map(({ file }) => file).filter((file) => !releases(file)).sort())
      .toEqual(Object.keys(HANDS_OVER));

    const loaderIndices = loaders.flatMap(({ file, source }) => owningPlugins(file, source, all))
      .map((name) => order.indexOf(name));
    for (const [file, { from, to, toFile }] of Object.entries(HANDS_OVER)) {
      const start = order.indexOf(from);
      const end = order.indexOf(to);
      expect(start, `${from} is not registered`).toBeGreaterThan(-1);
      expect(end, `${to} must run after ${from}`).toBeGreaterThan(start);
      expect(releases(toFile), `${toFile} must release what ${file} leaves cached`).toBe(true);
      // The receiver is the last reader: one after it would pin the corpus again.
      expect(loaderIndices.filter((index) => index > end)).toEqual([]);
    }
  });

  it('keeps the peak plugin itself off the shared cache', () => {
    // jobs-seo-pages parses data/jobs.json with its own readFileSync on
    // purpose: routing it through loadJobsJson would hand the 545 MB graph to
    // the module-level cache, which outlives the plugin and would survive the
    // very peak this test protects. Pinned so a well-meaning "de-duplicate the
    // loader" refactor has to read this comment first.
    const peak = all.find(({ source }) => declaredPluginNames(source).includes(PEAK_PLUGIN));
    expect(peak, `no build-plugins source declares ${PEAK_PLUGIN}`).toBeTruthy();
    expect(CALLS_LOAD.test(stripComments(peak!.source))).toBe(false);
  });

  it('releases function-scoped editorial partitions after their last reader', () => {
    const source = fs.readFileSync(path.join(PLUGIN_DIR, 'jobsSeoPagesPlugin.ts'), 'utf8');
    const checkpoint = source.indexOf("'jobsSeoPages: after corpus-release'");
    const nextPhase = source.indexOf('/* ── Per-canton city hubs');

    expect(checkpoint, 'jobsSeo corpus-release checkpoint disappeared').toBeGreaterThan(-1);
    expect(nextPhase, 'the editorial phase boundary disappeared').toBeGreaterThan(-1);

    for (const [partition, release] of [
      ['careClusterPartition', 'releaseCareClusterPartition'],
      ['locationPartition', 'releaseLocationPartition'],
    ] as const) {
      const lastReader = source.lastIndexOf(`partition: ${partition}`);
      const releaseCall = source.indexOf(`${release}();`);

      expect(lastReader, `${partition} has no visible builder reader`).toBeGreaterThan(-1);
      expect(releaseCall, `${partition} is not released`).toBeGreaterThan(lastReader);
      expect(releaseCall, `${partition} release moved past the next phase`).toBeLessThan(nextPhase);
      expect(releaseCall, `${partition} release moved past the checkpoint`).toBeLessThan(checkpoint);
    }
  });

  it('releases active-only indexes before company and editorial emission', () => {
    const source = fs.readFileSync(path.join(PLUGIN_DIR, 'jobsSeoPagesPlugin.ts'), 'utf8');
    const activeMarker = source.indexOf("logJobsSeoMem('after-active-pages'");
    const companyPhase = source.indexOf('/* ── Company landing pages', activeMarker);
    const companyEntries = source.indexOf('const companyEntries =');
    const companyRelease = source.indexOf('companyMap.clear();', companyEntries);
    const sitemapAssembly = source.indexOf('const sitemapJobs =', companyEntries);

    expect(activeMarker, 'active-pages checkpoint disappeared').toBeGreaterThan(-1);
    expect(companyPhase, 'company phase boundary disappeared').toBeGreaterThan(activeMarker);
    for (const release of [
      'relatedJobSelector.clear();',
      'relatedJobsByCategory.clear();',
      'relatedJobsByLocation.clear();',
      'canonicalCleanedCache.clear();',
    ]) {
      const releaseAt = source.indexOf(release);
      expect(releaseAt, `${release} disappeared`).toBeGreaterThan(-1);
      expect(releaseAt, `${release} moved past the active checkpoint`).toBeLessThan(activeMarker);
      expect(releaseAt, `${release} moved into the company phase`).toBeLessThan(companyPhase);
    }

    expect(companyEntries, 'company sitemap assembly disappeared').toBeGreaterThan(-1);
    expect(companyRelease, 'companyMap is not released').toBeGreaterThan(companyEntries);
    expect(companyRelease, 'companyMap released after sitemap assembly').toBeLessThan(sitemapAssembly);
  });

  it('evicts canonical fallback values at their last active reader', () => {
    const source = fs.readFileSync(path.join(PLUGIN_DIR, 'jobsSeoPagesPlugin.ts'), 'utf8');
    const memo = source.indexOf('const memoCanonicalCleaned =');
    const releaseHelper = source.indexOf('const releaseCanonicalCleanedAfterUse =');
    const memoRelease = source.indexOf('releaseCanonicalCleanedAfterUse(key);', memo);
    const activeMarker = source.indexOf("logJobsSeoMem('after-active-pages'");
    const activePhase = source.indexOf('const ACTIVE_HTML_CACHE_CHUNK_SIZE');
    const activeLoop = source.indexOf(
      'for (let activeJobIndex = 0; activeJobIndex < activeJobsToRender.length; activeJobIndex++)',
      activePhase,
    );
    const useCount = source.indexOf('const canonicalFallbackUsesRemaining =');
    const useCountClear = source.indexOf('canonicalFallbackUsesRemaining.clear();');

    expect(useCount, 'canonical fallback use counter disappeared').toBeGreaterThan(-1);
    expect(releaseHelper, 'canonical fallback release helper disappeared').toBeGreaterThan(-1);
    expect(memo, 'canonical fallback memo disappeared').toBeGreaterThan(releaseHelper);
    expect(memoRelease, 'memo no longer releases at last use').toBeGreaterThan(memo);
    expect(source).toContain('canonicalFallbackUsesRemaining.delete(key);');
    expect(source).toContain('canonicalFallbackUsesRemaining.get(key) || 0) === 0');
    expect(activeLoop, 'active jobs loop disappeared').toBeGreaterThan(activePhase);
    expect(useCountClear, 'canonical fallback use counter is not released').toBeGreaterThan(activeLoop);
    expect(useCountClear, 'canonical fallback use counter released too late').toBeLessThan(activeMarker);
  });

  it('keeps canonical fallback workers running in bounded active-job batches', () => {
    const source = fs.readFileSync(path.join(PLUGIN_DIR, 'jobsSeoPagesPlugin.ts'), 'utf8');
    const cap = source.match(/const CANONICAL_CLEANED_CACHE_MAX = (\d+);/);
    expect(cap, 'canonical fallback cache cap disappeared').not.toBeNull();
    expect(Number(cap![1]), 'canonical fallback cache cap is still corpus-sized').toBeLessThanOrEqual(2048);

    const batchSize = source.match(/const CANONICAL_FALLBACK_JOB_BATCH_SIZE = (\d+);/);
    expect(batchSize, 'canonical fallback active-job batch size disappeared').not.toBeNull();
    expect(Number(batchSize![1]), 'canonical fallback active-job batch must not be empty').toBeGreaterThan(0);
    expect(Number(batchSize![1]), 'one batch can exceed the canonical cache cap across four locales')
      .toBeLessThanOrEqual(512);

    const helper = source.indexOf('const cacheCanonicalCleaned =');
    const dispatch = source.indexOf('const dispatchCanonicalFallbackBatch =');
    const loadBatch = source.indexOf('const loadCanonicalFallbackBatch = async');
    const activeLoop = source.indexOf(
      'for (let activeJobIndex = 0; activeJobIndex < activeJobsToRender.length; activeJobIndex++)',
      loadBatch,
    );
    expect(helper, 'bounded canonical cache helper disappeared').toBeGreaterThan(-1);
    expect(dispatch, 'canonical fallback batch dispatcher disappeared').toBeGreaterThan(helper);
    expect(loadBatch, 'canonical fallback batch loader disappeared').toBeGreaterThan(dispatch);
    expect(activeLoop, 'active-job batches are not rendered incrementally').toBeGreaterThan(loadBatch);
    const dispatchedBatch = source.slice(dispatch, loadBatch);
    expect(dispatchedBatch).toContain('activeJobsToRender.slice(firstJob, firstJob + CANONICAL_FALLBACK_JOB_BATCH_SIZE)');
    expect(dispatchedBatch).not.toContain('for (const job of validJobs)');
    expect(dispatchedBatch).toContain('canonicalFallbackPool.clean(tuples)');
    const loadedBatch = source.slice(loadBatch, activeLoop);
    expect(loadedBatch).toContain('canonicalFallbackNext = dispatchCanonicalFallbackBatch(firstJob + CANONICAL_FALLBACK_JOB_BATCH_SIZE);');
    expect(loadedBatch).toContain('canonicalCleanedCache.clear();');
    expect(source.slice(activeLoop, activeLoop + 180)).toContain('activeJobIndex % CANONICAL_FALLBACK_JOB_BATCH_SIZE === 0');
    const activeLoopBody = source.slice(activeLoop, activeLoop + 700);
    expect(activeLoopBody).toContain('const job = activeJobsToRender[activeJobIndex];');
    expect(activeLoopBody).not.toContain('activeJobsToRender.slice(activeJobIndex,');
  });

  it('keeps the retention probe opt-in and limited to one candidate', () => {
    const source = fs.readFileSync(path.join(PLUGIN_DIR, 'jobsSeoPagesPlugin.ts'), 'utf8');

    expect(source).toContain('process.env[JOBS_SEO_RETENTION_PROBE_ENV]');
    expect(source).toContain('candidate=${retentionProbeCandidate}');
    expect(parseJobsSeoRetentionProbe(undefined)).toBeNull();
    expect(parseJobsSeoRetentionProbe('careClusterPartition')).toBe('careClusterPartition');
    expect(parseJobsSeoRetentionProbe(' locationPartition ')).toBe('locationPartition');
    expect(() => parseJobsSeoRetentionProbe('careClusterPartition,locationPartition'))
      .toThrow(JOBS_SEO_RETENTION_PROBE_ENV);

    expect(shouldReleaseJobsSeoRetentionCandidate(null, 'careClusterPartition')).toBe(true);
    expect(shouldReleaseJobsSeoRetentionCandidate('careClusterPartition', 'careClusterPartition')).toBe(true);
    expect(shouldReleaseJobsSeoRetentionCandidate('careClusterPartition', 'locationPartition')).toBe(false);
    expect(jobsSeoRetentionReleasePlan(null)).toEqual([...JOBS_SEO_RETENTION_PROBE_CANDIDATES]);
    expect(jobsSeoRetentionReleasePlan('careClusterPartition')).toEqual(['careClusterPartition']);
    expect(jobsSeoRetentionReleasePlan('locationPartition')).toEqual(['locationPartition']);
  });

  it('keeps the gcFreed extra-candidate probe opt-in, one-at-a-time, and logged', () => {
    const source = fs.readFileSync(path.join(PLUGIN_DIR, 'jobsSeoPagesPlugin.ts'), 'utf8');
    const extraLoop = source.indexOf('extraGcFreedProbeReleases(extraGcFreedProbeCandidate)');
    const checkpoint = source.indexOf("'jobsSeoPages: after corpus-release'");

    expect(source).toContain('process.env[JOBS_SEO_GCFREED_PROBE_ENV]');
    expect(source).toContain('logGcFreedProbeCheckpoint');
    expect(source).toContain('candidate=${extraGcFreedProbeCandidate}');
    expect(extraLoop, 'extra probe release loop disappeared').toBeGreaterThan(-1);
    expect(extraLoop, 'extra probe release moved past the checkpoint').toBeLessThan(checkpoint);

    expect(JOBS_SEO_GCFREED_PROBE_CANDIDATES.length).toBeGreaterThan(0);
    expect(selectGcFreedProbeCandidate(undefined, JOBS_SEO_GCFREED_PROBE_CANDIDATES)).toBeNull();
    expect(parseJobsSeoGcFreedProbe(undefined)).toBeNull();
    expect(extraGcFreedProbeReleases(null)).toEqual([]);
    expect(jobsSeoRetentionReleasePlan(null)).toEqual([...JOBS_SEO_RETENTION_PROBE_CANDIDATES]);

    const named = selectGcFreedProbeCandidate(
      JOBS_SEO_GCFREED_PROBE_CANDIDATES[0],
      JOBS_SEO_GCFREED_PROBE_CANDIDATES,
    );
    expect(named).toBe(JOBS_SEO_GCFREED_PROBE_CANDIDATES[0]);
    expect(extraGcFreedProbeReleases(named)).toEqual([named]);
    expect(extraGcFreedProbeReleases(named)).toHaveLength(1);
    expect(() => selectGcFreedProbeCandidate(
      `${JOBS_SEO_GCFREED_PROBE_CANDIDATES[0]},${JOBS_SEO_GCFREED_PROBE_CANDIDATES[1]}`,
      JOBS_SEO_GCFREED_PROBE_CANDIDATES,
    )).toThrow(JOBS_SEO_GCFREED_PROBE_ENV);
    expect(() => parseJobsSeoGcFreedProbe('not-a-candidate')).toThrow(JOBS_SEO_GCFREED_PROBE_ENV);

    const fields = gcFreedProbeLogFields(named, 12);
    expect(fields).toEqual({ candidate: named, gcFreed: 12 });
    expect(gcFreedProbeLogFields(null, 1)).toEqual({ candidate: 'none', gcFreed: 1 });
  });

  it('returns candidate and gcFreed from the shipped corpus-release checkpoint helper', () => {
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(String(args[0] ?? ''));
    };
    try {
      const named = JOBS_SEO_GCFREED_PROBE_CANDIDATES[0];
      const off = logGcFreedProbeCheckpoint(null);
      expect(off.candidate).toBe('none');
      expect(off).toHaveProperty('gcFreed');
      expect(typeof off.gcFreed).toBe('number');
      expect(logs.some((line) => line.includes('jobsSeoPages: after corpus-release') && line.includes('gcFreed='))).toBe(true);

      logs.length = 0;
      const on = logGcFreedProbeCheckpoint(named);
      expect(on.candidate).toBe(named);
      expect(on).toHaveProperty('gcFreed');
      expect(typeof on.gcFreed).toBe('number');
      expect(logs.some((line) =>
        line.includes(`candidate=${named}`) && line.includes('gcFreed='))).toBe(true);
      expect(logs.some((line) => line.includes(`candidate=${named} gcFreed=`))).toBe(true);
    } finally {
      console.log = originalLog;
    }
  });
});
