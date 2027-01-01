import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { describeRejectedHistoricalRoutes, planHistoricalJobRoutes } from '../scripts/lib/job-canton-relocation-plan.mjs';
import { loadHistoricalJobRouteSeeds } from '../scripts/lib/job-historical-route-seeds.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  assertMaxShardGrowthWithinPercent,
  jobCanonRedirectMapPlugin,
} from '../build-plugins/jobCanonRedirectMapPlugin';
import {
  knownSlugsLegacyFile,
  knownSlugsShardFile,
  knownSlugsShardIndex,
  readAllKnownJobSlugs,
  writeAllKnownJobSlugs,
} from '../scripts/lib/all-known-job-slugs-store.mjs';
import {
  assertBridgePathDistCoverage,
  assertBridgePathClassificationCoverage,
  isRetainedBridgePathSafeToEmit,
  buildTrackedJobCanonEntries,
  buildTrackedJobCanonEntriesFromPersistedRegistry,
  buildActiveJobBridgePathPlan,
  buildHistoricalJobCanonRoutes,
  classifyBridgePathsFromFinalWorkerMap,
  classifyBridgePaths,
  isPlannedJobCanonBridgeOwner,
  emitActiveJobCanonAliases,
  planActiveJobCanonAliases,
  reconcileFinalWorkerSlugMapRows,
  type ActiveJobSlugMapRow,
  type JobCanonEntryLike,
} from '../build-plugins/shared/jobCanonBridgePaths';
import { buildJobPagesManifest } from '../build-plugins/shared/jobPagesManifest.mjs';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { expiredRouteLedgerKey, expiredRoutePrefix } from '../build-plugins/shared/expiredArchiveRoute';
import { getSafeDistPageTargets } from '../build-plugins/shared/distPathSafety';
import { jobCanonTarget } from '../infra/cloudflare-worker/locale-router.js';
import {
  clearJobCanonOrderingFields,
  getJobCanonOrderingFields,
  serializeJobCanonOrderingFields,
  setJobCanonOrderingFields,
} from '../build-plugins/shared/jobCanonInputs';
import { localeJobsSplitPlugin } from '../build-plugins/localeJobsSplitPlugin';
import {
  _resetJobsSeoPagesSignalForTests,
  registerJobsSeoPagesProducer,
  setExpiredOffensiveAliases,
  setExpiredRoutePrefixes,
  setMasterSlugRedirects,
  setProvenHistoricalJobSources,
  resolveJobsSeoPagesFlushed,
  shouldAwaitJobsSeoPagesFlushed,
} from '../build-plugins/shared/buildSignals';
import {
  buildJobSlugShards,
  jobCanonV2ShardKey,
  jobSlugShardKey,
  type SlugMapJobEntry,
} from '../services/jobSlugShards';

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

vi.mock('../build-plugins/jobsSeoPagesPlugin', () => ({
  compareActiveJobsByStableOrder: (left: ActiveJobSlugMapRow, right: ActiveJobSlugMapRow) => {
    const timestamp = (job: ActiveJobSlugMapRow): number => {
      for (const value of [job.datePosted, job.firstSeenAt]) {
        const parsed = value ? new Date(String(value)).getTime() : 0;
        if (parsed > 0 && !Number.isNaN(parsed)) return parsed;
      }
      return 0;
    };
    const delta = timestamp(right) - timestamp(left);
    return delta || String(left.id || left.slug || '').localeCompare(String(right.id || right.slug || ''));
  },
  buildNativeJobPrefixIndex: () => ({}),
  buildReservedHubSlugs: () => new Set<string>(),
  nativeJobPathRecoveredByWorker: () => false,
}));

/**
 * The plugin emits dist/job-canon/<shard>.json (slug → {locale: section prefix})
 * from the canonical slug registry, so public/404.html / the Worker can redirect
 * a canton-drift orphan (same slug, wrong/old canton section) to the slug's
 * current canonical page at request time. Invariants:
 *   - the slug is keyed under the 2-char shard of its localized last segment,
 *   - the value is a PER-LOCALE object of canonical section prefixes (URL minus the
 *     slug segment) — NOT collapsed to one locale, since the slug is identical
 *     across locales and a flat value would 301 en/de/fr orphans to the IT page,
 *   - the same slug under a DIFFERENT requested canton rebuilds to the canonical.
 */
describe('jobCanonRedirectMapPlugin', () => {
  let tmp: string;
  let previousBuildLocale: string | undefined;

  const tracking = {
    'capo-ottimizzazione-portafoglio-ffs-zollikofen': {
      it: '/cerca-lavoro-berna/capo-ottimizzazione-portafoglio-ffs-zollikofen',
      de: '/de/jobs-in-bern/capo-ottimizzazione-portafoglio-ffs-zollikofen',
    },
    'data-engineer-acme-lugano': {
      it: '/cerca-lavoro-ticino/data-engineer-acme-lugano',
    },
    // Registry key = Italian slug; the French/English pages carry localized
    // slugs (one of them with the trailing slash some registry rows have).
    'acquirente-strategico-yellowshark-weinfelden': {
      it: '/cerca-lavoro-turgovia/acquirente-strategico-yellowshark-weinfelden',
      fr: '/fr/trouver-emploi-thurgovie/acheteur-strategique-yellowshark-weinfelden/',
      en: '/en/find-jobs-thurgau/strategic-buyer-yellowshark-weinfelden',
    },
    // A second key whose German page really ends in the first key: that exact
    // prefix must win over any alias for the first key in `de`.
    'einkaufer-yellowshark': {
      de: '/de/jobs-im-thurgau/acquirente-strategico-yellowshark-weinfelden',
    },
  };

  beforeAll(async () => {
    previousBuildLocale = process.env.BUILD_LOCALE;
    process.env.BUILD_LOCALE = 'it';
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-'));
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', 'jobs.json'), '[]');
    fs.mkdirSync(path.join(tmp, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'dist', 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'dist', 'data', 'jobs-slug-map.json'), '[]');
    fs.mkdirSync(path.join(tmp, 'dist', 'job-canon'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'dist', 'job-canon', 'manifest.json'), '{"stale":true}');
    setJobCanonOrderingFields([]);
    writeAllKnownJobSlugs(tracking, tmp);
    const plugin = jobCanonRedirectMapPlugin(tmp);
    await (plugin.closeBundle as () => Promise<void>).call(plugin);
  }, 60_000);

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (previousBuildLocale === undefined) delete process.env.BUILD_LOCALE;
    else process.env.BUILD_LOCALE = previousBuildLocale;
  });

  // v1 prefix shards are no longer emitted: the v2 hash shard is the registry.
  const readShard = (slug: string): Record<string, Record<string, string>> =>
    JSON.parse(fs.readFileSync(path.join(tmp, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey(slug)}.json`), 'utf-8'));

  const readV2Shard = (slug: string): Record<string, Record<string, string>> =>
    JSON.parse(fs.readFileSync(path.join(tmp, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey(slug)}.json`), 'utf-8'));

  it('maps the IT localized slug to its canonical section prefix', () => {
    const shard = readShard('capo-ottimizzazione-portafoglio-ffs-zollikofen');
    expect(shard['capo-ottimizzazione-portafoglio-ffs-zollikofen'].it).toBe('/cerca-lavoro-berna');
  });

  it('emits only v2 hash shards and no root v1 prefix shards', () => {
    const slug = 'capo-ottimizzazione-portafoglio-ffs-zollikofen';
    expect(readV2Shard(slug)[slug]).toBeDefined();
    const root = fs.readdirSync(path.join(tmp, 'dist', 'job-canon'));
    expect(root.filter((name) => /^[a-z0-9_]{2}\.json$/.test(name))).toEqual([]);
    expect(root).toContain('v2');
    const v2Files = fs.readdirSync(path.join(tmp, 'dist', 'job-canon', 'v2'));
    expect(v2Files.length).toBeGreaterThan(0);
    expect(v2Files.every((file) => /^[0-9a-f]{3}\.json$/.test(file))).toBe(true);
  });

  it('emits a schema 3 release manifest (no v1 section) with raw and emitted-order canonical digests', () => {
    const outputDir = path.join(tmp, 'dist', 'job-canon');
    const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8')) as {
      schemaVersion: number;
      logical: { entries: number; aliases: number; canonicalEntriesSha256: string };
      v2: { files: Record<string, { bytes: number; sha256: string; entries: number; aliases: number; canonicalEntriesSha256: string }> };
    };
    const canonicalEntry = (entry: Record<string, unknown>) => {
      const result: Record<string, unknown> = {};
      for (const locale of ['it', 'en', 'de', 'fr']) {
        if (typeof entry[locale] === 'string') result[locale] = entry[locale];
      }
      if (entry.alias && typeof entry.alias === 'object') {
        const aliases: Record<string, unknown> = {};
        for (const locale of ['it', 'en', 'de', 'fr']) {
          const value = (entry.alias as Record<string, unknown>)[locale];
          if (typeof value === 'string') aliases[locale] = value;
        }
        if (Object.keys(aliases).length > 0) result.alias = aliases;
      }
      return result;
    };
    const digestEntries = (
      map: Record<string, Record<string, unknown>>,
      emittedV1Order = false,
    ) => {
      const digest = createHash('sha256');
      const slugs = Object.keys(map);
      slugs.sort((left, right) => {
        const leftBucket = emittedV1Order ? jobCanonV2ShardKey(left) : '';
        const rightBucket = emittedV1Order ? jobCanonV2ShardKey(right) : '';
        if (leftBucket !== rightBucket) return leftBucket < rightBucket ? -1 : 1;
        return left < right ? -1 : left > right ? 1 : 0;
      });
      for (const slug of slugs) {
        digest.update(JSON.stringify(slug));
        digest.update(':');
        digest.update(JSON.stringify(canonicalEntry(map[slug])));
        digest.update('\n');
      }
      return digest.digest('hex');
    };
    const readFiles = (
      directory: string,
      files: typeof manifest.v2.files,
      emittedV1Order = false,
    ) => {
      const maps = new Map<string, Record<string, unknown>>();
      let entries = 0;
      let aliases = 0;
      for (const [filename, spec] of Object.entries(files)) {
        const raw = fs.readFileSync(path.join(directory, filename));
        expect(raw.length).toBe(spec.bytes);
        expect(createHash('sha256').update(raw).digest('hex')).toBe(spec.sha256);
        const map = JSON.parse(raw.toString('utf8')) as Record<string, Record<string, unknown>>;
        expect(Object.keys(map).length).toBe(spec.entries);
        const aliasCount = Object.values(map).reduce((total, entry) =>
          total + (entry.alias && typeof entry.alias === 'object' ? Object.keys(entry.alias).length : 0), 0);
        expect(aliasCount).toBe(spec.aliases);
        expect(digestEntries(map, emittedV1Order)).toBe(spec.canonicalEntriesSha256);
        entries += spec.entries;
        aliases += spec.aliases;
        for (const [slug, entry] of Object.entries(map)) maps.set(slug, entry);
      }
      return { maps, entries, aliases };
    };

    expect(manifest.schemaVersion).toBe(3);
    expect(Object.keys(manifest).sort()).toEqual(['logical', 'schemaVersion', 'v2']);
    expect(Object.keys(manifest.logical).sort()).toEqual(['aliases', 'canonicalEntriesSha256', 'entries']);
    expect(manifest.logical.canonicalEntriesSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8')).not.toContain('stale');

    const v2 = readFiles(path.join(outputDir, 'v2'), manifest.v2.files);
    expect(v2.entries).toBe(manifest.logical.entries);
    expect(v2.aliases).toBe(manifest.logical.aliases);

    const logicalDigest = createHash('sha256');
    for (const filename of Object.keys(manifest.v2.files).sort()) {
      const map = JSON.parse(fs.readFileSync(path.join(outputDir, 'v2', filename), 'utf8')) as Record<string, Record<string, unknown>>;
      for (const slug of Object.keys(map).sort()) {
        logicalDigest.update(JSON.stringify(slug));
        logicalDigest.update(':');
        logicalDigest.update(JSON.stringify(canonicalEntry(map[slug])));
        logicalDigest.update('\n');
      }
    }
    expect(logicalDigest.digest('hex')).toBe(manifest.logical.canonicalEntriesSha256);
  });

  it('binds the exact canton-root scope to producer and native publication digests', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-canton-root-'));
    const slug = 'archived-zurich-fixture';
    const output = path.join(root, 'dist', 'job-canon');
    const shardName = `${jobCanonV2ShardKey(slug)}.json`;
    const shardFile = path.join(output, 'v2', shardName);
    const manifestPath = path.join(output, 'manifest.json');
    const overrideFile = path.join(root, 'data', 'job-canonical-overrides.json');
    const prefix = { it: '/cerca-lavoro-zurigo', en: '/en/find-jobs-zurich' };
    const policy = { slug, locale: 'de', path: '/de/jobs-in-zurich/' };
    const runConfig = async (config: string) => {
      fs.writeFileSync(overrideFile, config);
      setJobCanonOrderingFields([]);
      const plugin = jobCanonRedirectMapPlugin(root);
      await (plugin.closeBundle as () => Promise<void>).call(plugin);
    };
    const run = (scope: unknown) => runConfig(JSON.stringify({ overrides: {}, cantonRootRedirects: scope }));
    const publicationGate = () => execFileSync('bash', [
      '-c', 'source scripts/lib/deploy-it-pages-prep.sh && _validate_pages_job_canon_release "$1" 1001',
      'validate', output,
    ], { encoding: 'utf8', stdio: 'pipe' });
    try {
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
      fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), '[]');
      writeAllKnownJobSlugs({
        [slug]: { it: `${prefix.it}/${slug}/`, en: `${prefix.en}/${slug}/` },
      }, root);
      await run([policy]);
      const authorized = { ...prefix, cantonRootRedirects: { de: policy.path } };
      const raw = fs.readFileSync(shardFile);
      expect(JSON.parse(raw.toString())).toEqual({ [slug]: authorized });
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const canonicalHash = createHash('sha256').update(`${JSON.stringify(slug)}:${JSON.stringify(authorized)}\n`).digest('hex');
      expect(manifest.v2.files[shardName].sha256).toBe(createHash('sha256').update(raw).digest('hex'));
      expect(manifest.v2.files[shardName].canonicalEntriesSha256).toBe(canonicalHash);
      expect(manifest.logical.canonicalEntriesSha256).toBe(canonicalHash);
      expect(() => publicationGate()).not.toThrow();

      const changed = JSON.stringify({ [slug]: { ...authorized, cantonRootRedirects: { de: '/de/jobs-in-bern/' } } });
      fs.writeFileSync(shardFile, changed);
      manifest.v2.files[shardName].bytes = Buffer.byteLength(changed);
      manifest.v2.files[shardName].sha256 = createHash('sha256').update(changed).digest('hex');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      try {
        publicationGate();
        throw new Error('The publication gate accepted a modified canton-root scope');
      } catch (error) {
        expect(String((error as { stderr?: string }).stderr)).toMatch(/canonical digest does not match manifest/);
      }

      await expect(runConfig(`{"cantonRootRedirects":[${JSON.stringify(policy)}],"cantonRootRedirects":[]}`))
        .rejects.toThrow(/duplicate JSON object key "cantonRootRedirects"/);
      await expect(runConfig(`{"cantonRootRedirects":[{"path":"/de/jobs-in-bern/",${JSON.stringify(policy).slice(1)}]}`))
        .rejects.toThrow(/duplicate JSON object key "path"/);
      await expect(run([policy, policy])).rejects.toThrow(/Duplicate job-canon canton-root locale/);
      await expect(run([{ ...policy, slug: 'unknown-zurich' }])).rejects.toThrow(/scope names an unknown slug/);
      await expect(run([{ ...policy, locale: 'en', path: '/en/find-jobs-zurich/' }])).rejects.toThrow(/conflicts with route ownership/);
      await expect(run([{ ...policy, path: '/de/artikel-schweiz/' }])).rejects.toThrow(/Invalid canonical canton-root redirect target/);
      await expect(run([{ ...policy, path: '/de/jobs-in-schweiz/' }])).rejects.toThrow(/Invalid canonical canton-root redirect target/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('emits a v2 shard larger than the former size threshold with valid integrity metadata', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-large-v2-shard-'));
    const previousLocale = process.env.BUILD_LOCALE;
    const previousOrderingFields = getJobCanonOrderingFields();
    const prefix = `/cerca-lavoro-${'x'.repeat(3500)}`;
    const matchingSlugs: string[] = [];
    const shardKey = jobCanonV2ShardKey('large-shard-fixture-0');
    for (let index = 0; matchingSlugs.length < 100; index += 1) {
      const slug = `large-shard-fixture-${index}`;
      if (jobCanonV2ShardKey(slug) === shardKey) matchingSlugs.push(slug);
    }
    const registry = Object.fromEntries(
      matchingSlugs.map((slug) => [slug, { it: `${prefix}/${slug}` }]),
    );

    process.env.BUILD_LOCALE = 'it';
    try {
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
      fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), '[]');
      writeAllKnownJobSlugs(registry, root);
      setJobCanonOrderingFields([]);

      const plugin = jobCanonRedirectMapPlugin(root);
      await (plugin.closeBundle as () => Promise<void>).call(plugin);

      const outputDir = path.join(root, 'dist', 'job-canon');
      const relativeFile = `${shardKey}.json`;
      const rawShard = fs.readFileSync(path.join(outputDir, 'v2', relativeFile));
      const shard = JSON.parse(rawShard.toString('utf8')) as Record<string, { it?: string }>;
      const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8')) as {
        logical: { entries: number; aliases: number; canonicalEntriesSha256: string };
        v2: { files: Record<string, {
          bytes: number;
          sha256: string;
          entries: number;
          aliases: number;
          canonicalEntriesSha256: string;
        }> };
      };
      const fileManifest = manifest.v2.files[relativeFile];
      const canonicalDigest = createHash('sha256');
      for (const slug of [...matchingSlugs].sort()) {
        canonicalDigest.update(JSON.stringify(slug));
        canonicalDigest.update(':');
        canonicalDigest.update(JSON.stringify({ it: prefix }));
        canonicalDigest.update('\n');
      }
      const expectedCanonicalDigest = canonicalDigest.digest('hex');

      expect(rawShard.byteLength).toBeGreaterThan(256 * 1024);
      expect(Object.keys(shard).sort()).toEqual([...matchingSlugs].sort());
      expect(Object.values(shard).every((entry) => entry.it === prefix)).toBe(true);
      expect(fileManifest).toMatchObject({
        bytes: rawShard.byteLength,
        sha256: createHash('sha256').update(rawShard).digest('hex'),
        entries: matchingSlugs.length,
        aliases: 0,
        canonicalEntriesSha256: expectedCanonicalDigest,
      });
      expect(manifest.logical).toMatchObject({
        entries: matchingSlugs.length,
        aliases: 0,
        canonicalEntriesSha256: expectedCanonicalDigest,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (previousLocale === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = previousLocale;
      if (previousOrderingFields) {
        setJobCanonOrderingFields(
          [...previousOrderingFields].map(([id, fields]) => ({ id, ...fields })),
        );
      } else clearJobCanonOrderingFields();
    }
  }, 60_000);

  it('reconstructs the same Worker targets as PR-A registry output for bridge candidates', () => {
    const logicalTracking = readAllKnownJobSlugs(tmp) as Record<string, Record<string, string>>;
    const candidateSlugs = new Set(Object.keys(logicalTracking));
    for (const paths of Object.values(logicalTracking)) {
      for (const value of Object.values(paths ?? {})) {
        const slug = typeof value === 'string' ? value.replace(/\/+$/, '').split('/').pop() : '';
        if (slug) candidateSlugs.add(slug);
      }
    }
    const reconstructed = buildTrackedJobCanonEntries(logicalTracking, candidateSlugs);
    const emitted = new Map<string, Record<string, unknown>>();
    for (const file of fs.readdirSync(path.join(tmp, 'dist', 'job-canon', 'v2'))) {
      if (!/^[0-9a-f]{3}\.json$/.test(file)) continue;
      const shard = JSON.parse(fs.readFileSync(path.join(tmp, 'dist', 'job-canon', 'v2', file), 'utf8')) as Record<string, Record<string, unknown>>;
      for (const [slug, entry] of Object.entries(shard)) emitted.set(slug, entry);
    }

    for (const slug of candidateSlugs) {
      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        expect(jobCanonTarget(reconstructed.entries.get(slug), slug, locale))
          .toBe(jobCanonTarget(emitted.get(slug), slug, locale));
      }
    }
  });

  it('uses the shared djb2-xor hash for v2 and keeps the legacy 256-bucket modulo', () => {
    for (const slug of [
      'servizio-clienti-transport-specialista-cippa-trasporti-sa-chiasso',
      'verkaufer-in-kassen-services-coop-genossenschaft-sins',
      'verkäufer-élève-東京',
    ]) {
      expect(Number.parseInt(jobCanonV2ShardKey(slug), 16) % 256)
        .toBe(Number.parseInt(jobSlugShardKey(slug), 16));
    }
  });

  it('keeps the v2 hash in parity with the Worker implementation', () => {
    // Expected keys are taken from the Worker implementation in PR #18442.
    // The branch base can predate that change, so these vectors keep the parity
    // test independent of which Worker blob a local sparse checkout materializes.
    expect(jobCanonV2ShardKey('servizio-clienti-transport-specialista-cippa-trasporti-sa-chiasso')).toBe('c63');
    expect(jobCanonV2ShardKey('verkaufer-in-kassen-services-coop-genossenschaft-sins')).toBe('675');
    expect(jobCanonV2ShardKey('verkäufer-élève-東京')).toBe('b6c');
  });

  it('keeps the DE prefix under its own locale (no cross-locale collapse to IT)', () => {
    // it + de share the same last segment; the per-locale object preserves BOTH,
    // so a /de orphan never 301s to the IT page (the bug this map shape prevents).
    const shard = readShard('capo-ottimizzazione-portafoglio-ffs-zollikofen');
    const entry = shard['capo-ottimizzazione-portafoglio-ffs-zollikofen'];
    expect(entry.it).toBe('/cerca-lavoro-berna');
    expect(entry.de).toBe('/de/jobs-in-bern');
  });

  it('rebuilds a canton-orphan request to the canonical page per locale (consumer logic)', () => {
    // Request the same slug under the WRONG canton — the consumer rebuilds the URL
    // using the prefix for the REQUEST's own locale.
    const shard = readShard('capo-ottimizzazione-portafoglio-ffs-zollikofen');
    const slug = 'capo-ottimizzazione-portafoglio-ffs-zollikofen';
    const itCanon = `${shard[slug].it}/${slug}/`;
    expect(itCanon).toBe('/cerca-lavoro-berna/capo-ottimizzazione-portafoglio-ffs-zollikofen/');
    expect(itCanon).not.toBe('/cerca-lavoro-ticino/capo-ottimizzazione-portafoglio-ffs-zollikofen/');
    const deCanon = `${shard[slug].de}/${slug}/`;
    // A /de orphan must resolve to the DE page, never the IT one.
    expect(deCanon).toBe('/de/jobs-in-bern/capo-ottimizzazione-portafoglio-ffs-zollikofen/');
    expect(deCanon).not.toBe(itCanon);
  });

  // The build no longer writes a 200 copy at /<loc>/<TI section>/<registry key>/
  // for en/de/fr; when this locale's page has a DIFFERENT slug the Worker needs
  // the full localized path to 301 there (`alias`).
  it('records an en/de/fr alias when the localized slug differs from the registry key', () => {
    const entry = readShard('acquirente-strategico-yellowshark-weinfelden')['acquirente-strategico-yellowshark-weinfelden'] as unknown as {
      it?: string; fr?: string; en?: string; de?: string; alias?: Record<string, string>;
    };
    expect(entry.it).toBe('/cerca-lavoro-turgovia');
    expect(entry.fr).toBeUndefined();
    expect(entry.alias?.fr).toBe('/fr/trouver-emploi-thurgovie/acheteur-strategique-yellowshark-weinfelden');
    expect(entry.alias?.en).toBe('/en/find-jobs-thurgau/strategic-buyer-yellowshark-weinfelden');
  });

  it('lets an exact prefix win over an alias and never aliases IT', () => {
    const entry = readShard('acquirente-strategico-yellowshark-weinfelden')['acquirente-strategico-yellowshark-weinfelden'] as unknown as {
      de?: string; alias?: Record<string, string>;
    };
    expect(entry.de).toBe('/de/jobs-im-thurgau');
    expect(entry.alias?.de).toBeUndefined();
    expect(entry.alias?.it).toBeUndefined();
    // Keys whose localized slug equals the key get no alias at all.
    const same = readShard('capo-ottimizzazione-portafoglio-ffs-zollikofen')['capo-ottimizzazione-portafoglio-ffs-zollikofen'] as unknown as {
      alias?: unknown;
    };
    expect(same.alias).toBeUndefined();
  });
});

describe('active job aliases in the IT /job-canon publishing leg', () => {
  let tmp: string;
  let previousBuildLocale: string | undefined;
  let previousBuildStage: string | undefined;
  let previousOrderingHandoffPath: string | undefined;
  let activePluginLogs: string[] = [];

  const job = (
    id: string,
    canton: string,
    slugs: Record<'it' | 'en' | 'de' | 'fr', string>,
    extras: Pick<ActiveJobSlugMapRow, 'previousSlugs' | 'previousSlugsByLocale'> = {},
  ): ActiveJobSlugMapRow => ({ id, slug: slugs.it, canton, slugByLocale: slugs, ...extras });

  const activeJobs: ActiveJobSlugMapRow[] = [
    job('localized-claimant', 'ZH', {
      it: 'locale-it-current', en: 'locale-en-current', de: 'locale-de-current', fr: 'locale-fr-current',
    }, {
      previousSlugsByLocale: {
        it: ['legacy-it-v1'],
        en: ['legacy-en-v1', 'cross-foreign-en-v1', 'registry-collision-old-v1'],
        de: ['legacy-de-v1'],
        fr: ['legacy-fr-v1'],
      },
    }),
    job('transferred-locale-route', 'ZH', {
      it: 'transfer-current-it', en: 'transfer-current-en',
      de: 'transfer-current-de', fr: 'transfer-current-fr',
    }, { previousSlugsByLocale: { en: ['transfer-old-en'] } }),
    job('cross-bucket-projection', 'AG', {
      it: 'cross-bucket-current-it', en: 'cross-bucket-current-en',
      de: 'cross-bucket-current-de', fr: 'cross-bucket-current-fr',
    }, {
      previousSlugsByLocale: {
        it: ['bucket-cross-a'],
        en: ['bucket-cross-b'],
        fr: ['bucket-cross-c'],
      },
    }),
    job('flat-claimant', 'GE', {
      it: 'flat-it-current', en: 'flat-en-current', de: 'flat-de-current', fr: 'flat-fr-current',
    }, { previousSlugs: ['flat-old-v1'] }),
    job('winner-a', 'ZH', {
      it: 'winner-a-it', en: 'winner-a-en', de: 'winner-a-de', fr: 'winner-a-fr',
    }, { previousSlugsByLocale: { it: ['shared-old-v1'] } }),
    job('winner-b', 'ZH', {
      it: 'winner-b-it', en: 'winner-b-en', de: 'winner-b-de', fr: 'winner-b-fr',
    }, { previousSlugsByLocale: { it: ['shared-old-v1'] } }),
    job('real-page-claimant', 'VD', {
      it: 'real-current-it', en: 'real-current-en', de: 'real-current-de', fr: 'real-current-fr',
    }, { previousSlugsByLocale: { it: ['real-old-v1'] } }),
    job('active-slug-wins', 'TI', {
      it: 'real-old-v1', en: 'active-slug-en', de: 'active-slug-de', fr: 'active-slug-fr',
    }),
    job('cippatrasporti-c38396f76831', 'TI', {
      it: 'customer-service-transport-specialist-cippa-trasporti-sa-chiasso',
      en: 'customer-service-transport-specialist-cippa-trasporti-sa-chiasso-en',
      de: 'kundenservice-transport-spezialist-cippa-trasporti-sa-chiasso',
      fr: 'specialiste-service-client-transport-cippa-trasporti-sa-chiasso',
    }, {
      previousSlugsByLocale: {
        it: ['servizio-clienti-transport-specialista-cippa-trasporti-sa-chiasso'],
      },
    }),
    job('sins-active-prefix', 'AG', {
      it: 'sins-it-current', en: 'sins-en-current',
      de: 'verkaufer-in-kassen-services-coop-genossenschaft-sins', fr: 'sins-fr-current',
    }),
    job('prefix-conflict-ag', 'AG', {
      it: 'prefix-conflict-ag-it', en: 'prefix-conflict-ag-en',
      de: 'shared-active-prefix-conflict', fr: 'prefix-conflict-ag-fr',
    }),
    job('prefix-conflict-zh', 'ZH', {
      it: 'prefix-conflict-zh-it', en: 'prefix-conflict-zh-en',
      de: 'shared-active-prefix-conflict', fr: 'prefix-conflict-zh-fr',
    }),
    job('locale-prefix-owner', 'ZH', {
      it: 'locale-prefix-legacy-v1', en: 'locale-prefix-current-en',
      de: 'locale-prefix-legacy-v1', fr: 'locale-prefix-legacy-v1',
    }, { previousSlugsByLocale: { en: ['locale-prefix-legacy-v1'] } }),
    job('ambiguous-zh', 'ZH', {
      it: 'ambiguous-zh-it', en: 'ambiguous-zh-en', de: 'ambiguous-zh-de', fr: 'ambiguous-zh-fr',
    }, { previousSlugsByLocale: { it: ['ambiguous-old-v1'] } }),
    job('ambiguous-vd', 'VD', {
      it: 'ambiguous-vd-it', en: 'ambiguous-vd-en', de: 'ambiguous-vd-de', fr: 'ambiguous-vd-fr',
    }, { previousSlugsByLocale: { it: ['ambiguous-old-v1'] } }),
    job('auto-alias', 'TI', {
      it: 'same-real-slug', en: 'same-real-slug', de: 'same-real-slug', fr: 'same-real-slug',
    }, {
      previousSlugsByLocale: {
        it: ['same-real-slug'], en: ['same-real-slug'], de: ['same-real-slug'], fr: ['same-real-slug'],
      },
    }),
    // Deliberately older first in the artifact: jobsSeoPagesPlugin orders by
    // datePosted, and the newer claimant owns a colliding cross-locale path.
    { ...job('cross-a-older', 'GE', {
      it: 'cross-a-it', en: 'cross-foreign', de: 'cross-a-de', fr: 'cross-a-fr',
    }), datePosted: daysAgo(43) },
    { ...job('cross-z-newer', 'ZH', {
      it: 'cross-z-it', en: 'cross-foreign', de: 'cross-z-de', fr: 'cross-z-fr',
    }), datePosted: daysAgo(12) },
    job('worker-override-claim', 'ZH', {
      it: 'worker-override-claim-it', en: 'worker-override-claim-en',
      de: 'worker-override-claim-de', fr: 'worker-override-claim-fr',
    }, {
      previousSlugsByLocale: {
        it: [
          'worker-override-omitted-en',
          'worker-effective-direct-en',
          'worker-native-recovery-en',
          'worker-duplicate-entry-en',
        ],
      },
    }),
    // Original-title slug shared by DE only; the registry still holds the old
    // identity path in en/fr (the era when every locale used that slug). The
    // identity path is the requested URL itself, so it is not Worker recovery.
    job('identity-shadow', 'ZH', {
      it: 'identity-shadow-it', en: 'identity-shadow-en',
      de: 'identity-shadow-original', fr: 'identity-shadow-fr',
    }),
    job('translated-direct', 'ZH', {
      it: 'translated-direct-it', en: 'translated-direct-en',
      de: 'translated-direct-de', fr: 'translated-direct-fr',
    }, { previousSlugsByLocale: { it: ['translated-direct-old'] } }),
    job('worker-reset-route', 'ZH', {
      it: 'worker-reset-route-it', en: 'worker-reset-route-en',
      de: 'worker-reset-candidate', fr: 'worker-reset-route-fr',
    }),
    job('worker-reset-target-route', 'ZH', {
      it: 'worker-reset-target-it', en: 'worker-reset-target-en',
      de: 'worker-reset-target-de', fr: 'worker-reset-native-target',
    }),
  ];

  beforeAll(async () => {
    previousBuildLocale = process.env.BUILD_LOCALE;
    previousBuildStage = process.env.BUILD_STAGE;
    previousOrderingHandoffPath = process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH;
    process.env.BUILD_LOCALE = 'it';
    process.env.BUILD_STAGE = 'ssg';
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-active-'));
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', 'jobs.json'), '[]');
    fs.mkdirSync(path.join(tmp, 'dist', 'data'), { recursive: true });
    setJobCanonOrderingFields(activeJobs);
    const orderingHandoffPath = path.join(tmp, 'job-canon-ordering-fields.json');
    process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = orderingHandoffPath;
    fs.writeFileSync(orderingHandoffPath, serializeJobCanonOrderingFields());
    clearJobCanonOrderingFields();
    const publicSlugMapRows = activeJobs.map((job) => {
      const { datePosted: _datePosted, firstSeenAt: _firstSeenAt, ...row } = job;
      return row;
    });
    fs.writeFileSync(path.join(tmp, 'dist', 'data', 'jobs-slug-map.json'), JSON.stringify(publicSlugMapRows));
    fs.writeFileSync(path.join(tmp, 'data', 'previous-slug-winners.json'), JSON.stringify({
      'ZH::it::shared-old-v1': {
        winnerJobIdentifier: 'winner-b',
        winnerCanonical: 'winner-b-it',
        decidedAt: '2026-11-13T00:00:00.000Z',
        lastSeenAt: '2026-11-13T00:00:00.000Z',
        score: 0.7,
        candidatesCount: 2,
        canton: 'ZH',
      },
    }));
    writeAllKnownJobSlugs({
      'real-old-v1': { it: '/cerca-lavoro-ticino/real-old-v1' },
      'servizio-clienti-transport-specialista-cippa-trasporti-sa-chiasso': {
        it: '/cerca-lavoro-ticino/servizio-clienti-transport-specialista-cippa-trasporti-sa-chiasso',
      },
      'locale-prefix-legacy-v1': {
        it: '/cerca-lavoro-ticino/locale-prefix-legacy-v1',
        en: '/en/find-jobs-geneva/locale-prefix-legacy-v1',
        de: '/de/jobs-im-genf/locale-prefix-legacy-v1',
        fr: '/fr/trouver-emploi-geneve/locale-prefix-legacy-v1',
      },
      'registry-collision-old-v1': {
        it: '/cerca-lavoro-ticino/registry-collision-old-v1',
        en: '/en/find-jobs-thurgau/registry-canonical-v1',
      },
      'cross-foreign': { en: '/en/find-jobs-geneva/cross-foreign' },
      'verkaufer-in-kassen-services-coop-genossenschaft-sins': {
        de: '/de/jobs-im-zurich/verkaufer-in-kassen-services-coop-genossenschaft-sins',
      },
      'shared-active-prefix-conflict': {
        de: '/de/jobs-in-zurich/shared-active-prefix-conflict',
      },
      'unknown-canton-legacy-de': {
        de: '/de/jobs-im-atlantis/unknown-canton-legacy-de',
      },
      'worker-override-omitted-en': { de: '/de/jobs-im-tessin/worker-override-omitted-en' },
      'worker-effective-direct-en': { en: '/en/find-jobs-geneva/worker-effective-direct-en' },
      'identity-shadow-original': {
        it: '/cerca-lavoro-zurigo/identity-shadow-original',
        en: '/en/find-jobs-zurich/identity-shadow-original',
        de: '/de/jobs-in-zurich/identity-shadow-original',
        fr: '/fr/trouver-emploi-zurich/identity-shadow-original',
      },
      'translated-direct-old': {
        en: '/en/find-jobs-zurich/translated-direct-en',
      },
      'worker-native-recovery-en': { de: '/de/jobs-im-tessin/worker-native-recovery-en' },
      'worker-override-claim-en': { en: '/en/find-jobs-zurich/worker-native-recovery-en' },
      'worker-duplicate-entry-en': { de: '/de/jobs-im-tessin/worker-duplicate-entry-en' },
      'worker-reset-candidate': { en: '/en/find-jobs-zurich/worker-reset-candidate' },
    }, tmp);
    const duplicateSlug = 'worker-duplicate-entry-en';
    const duplicateShardFile = knownSlugsShardFile(knownSlugsShardIndex(duplicateSlug), tmp);
    const duplicateShard = JSON.parse(fs.readFileSync(duplicateShardFile, 'utf-8')) as {
      slugs: Record<string, Record<string, string>>;
    };
    delete duplicateShard.slugs[duplicateSlug];
    const duplicateShardEntries = Object.entries(duplicateShard.slugs).map(([slug, paths]) =>
      `    ${JSON.stringify(slug)}: ${JSON.stringify(paths)}`);
    duplicateShardEntries.push(
      `    ${JSON.stringify(duplicateSlug)}: ${JSON.stringify({ en: `/en/find-jobs-geneva/${duplicateSlug}` })}`,
      `    ${JSON.stringify(duplicateSlug)}: ${JSON.stringify({ de: `/de/jobs-im-tessin/${duplicateSlug}` })}`,
    );
    fs.writeFileSync(
      duplicateShardFile,
      `{
  "slugs": {
${duplicateShardEntries.join(',\n')}
  }
}
`,
    );
    fs.writeFileSync(knownSlugsLegacyFile(tmp), JSON.stringify({
      'worker-override-omitted-en': { en: '/en/find-jobs-geneva/worker-override-omitted-en' },
      'worker-effective-direct-en': { en: '/en/find-jobs-geneva/worker-effective-direct-en' },
      'worker-native-recovery-en': { en: '/en/find-jobs-geneva/worker-native-recovery-en' },
      'worker-reset-candidate': { en: '/en/find-jobs-zurich/worker-reset-candidate' },
    }));
    const resetSlug = 'worker-reset-candidate';
    const resetShardFile = knownSlugsShardFile(knownSlugsShardIndex(resetSlug), tmp);
    const resetShard = JSON.parse(fs.readFileSync(resetShardFile, 'utf-8')) as {
      slugs: Record<string, Record<string, string>>;
    };
    delete resetShard.slugs[resetSlug];
    const resetShardEntries = Object.entries(resetShard.slugs).map(([slug, paths]) =>
      '    ' + JSON.stringify(slug) + ': ' + JSON.stringify(paths));
    resetShardEntries.push(
      '    ' + JSON.stringify(resetSlug) + ': ' + JSON.stringify({
        en: '/en/find-jobs-ticino/worker-reset-candidate',
        de: '/de/jobs-im-tessin/worker-reset-candidate',
        fr: '/fr/trouver-emploi-tessin/worker-reset-candidate',
      }),
      '    ' + JSON.stringify(resetSlug) + ': ' + JSON.stringify({
        en: '/en/find-jobs-ticino/worker-reset-candidate',
        de: '/de/jobs-in-zurich/worker-reset-native-target',
        fr: '/fr/trouver-emploi-zurich/worker-reset-candidate',
      }),
    );
    fs.writeFileSync(resetShardFile, [
      '{',
      '  "slugs": {',
      resetShardEntries.join(',\n'),
      '  }',
      '}',
      '',
    ].join('\n'));
    const plugin = jobCanonRedirectMapPlugin(tmp);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await (plugin.closeBundle as () => Promise<void>).call(plugin);
      activePluginLogs = logSpy.mock.calls.map((call) => String(call[0]));
    } finally {
      logSpy.mockRestore();
    }
  }, 60_000);

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    clearJobCanonOrderingFields();
    if (previousBuildLocale === undefined) delete process.env.BUILD_LOCALE;
    else process.env.BUILD_LOCALE = previousBuildLocale;
    if (previousBuildStage === undefined) delete process.env.BUILD_STAGE;
    else process.env.BUILD_STAGE = previousBuildStage;
    if (previousOrderingHandoffPath === undefined) delete process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH;
    else process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = previousOrderingHandoffPath;
  });

  const readShard = (slug: string): Record<string, Record<string, unknown>> =>
    JSON.parse(fs.readFileSync(path.join(tmp, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey(slug)}.json`), 'utf-8'));

  const readEntry = (slug: string): JobCanonEntryLike | undefined => {
    const file = path.join(tmp, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey(slug)}.json`);
    if (!fs.existsSync(file)) return undefined;
    return JSON.parse(fs.readFileSync(file, 'utf-8'))[slug] as JobCanonEntryLike | undefined;
  };

  const readV2Entry = readEntry;

  it('emits each locale-aware previous slug in its own locale, plus cross-locale bridges', () => {
    const cases = [
      ['legacy-it-v1', 'it', '/cerca-lavoro-zurigo/locale-it-current'],
      ['legacy-en-v1', 'en', '/en/find-jobs-zurich/locale-en-current'],
      ['legacy-de-v1', 'de', '/de/jobs-in-zurich/locale-de-current'],
      ['legacy-fr-v1', 'fr', '/fr/trouver-emploi-zurich/locale-fr-current'],
      ['cross-foreign-en-v1', 'it', '/cerca-lavoro-zurigo/locale-it-current'],
      ['locale-en-current', 'it', '/cerca-lavoro-zurigo/locale-it-current'],
    ] as const;
    for (const [slug, locale, target] of cases) {
      expect(readEntry(slug)?.alias?.[locale]).toBe(target);
    }
  });

  it('publishes a transferred locale route as an alias in the v2 shard', () => {
    const entry = readEntry('transfer-old-en');
    expect(entry?.alias?.en).toBe('/en/find-jobs-zurich/transfer-current-en');
    expect(readV2Entry('transfer-old-en')).toEqual(entry);
  });

  it('projects active aliases into the bucket that owns each previous slug', () => {
    const previousSlugs = ['bucket-cross-a', 'bucket-cross-b', 'bucket-cross-c'];
    expect(new Set(previousSlugs.map(jobCanonV2ShardKey)).size).toBe(previousSlugs.length);
    const cases = [
      ['bucket-cross-a', 'it'],
      ['bucket-cross-b', 'en'],
      ['bucket-cross-c', 'fr'],
    ] as const;
    for (const [slug, locale] of cases) {
      const entry = readEntry(slug);
      expect(entry?.alias?.[locale]).toMatch(/^\//);
      expect(readV2Entry(slug)).toEqual(entry);
    }
  });

  it('fans flat legacy previousSlugs out to all four locale prefixes', () => {
    const alias = readEntry('flat-old-v1')?.alias;
    expect(alias).toEqual({
      it: '/cerca-lavoro-ginevra/flat-it-current',
      en: '/en/find-jobs-geneva/flat-en-current',
      de: '/de/jobs-in-genf/flat-de-current',
      fr: '/fr/trouver-emploi-geneve/flat-fr-current',
    });
  });

  it('uses the previousSlugWinners registry winner for a contested slug', () => {
    expect(readEntry('shared-old-v1')?.alias?.it).toBe('/cerca-lavoro-zurigo/winner-b-it');
  });

  it('keeps a registry alias when active bridge candidates claim the same locale and slug', () => {
    expect(readEntry('registry-collision-old-v1')?.alias?.en)
      .toBe('/en/find-jobs-thurgau/registry-canonical-v1');
  });

  it('uses the effective registry locale map and preserves separate native recovery evidence', () => {
    expect(readEntry('worker-override-omitted-en')?.alias?.en)
      .toBe('/en/find-jobs-zurich/worker-override-claim-en');
    expect(readEntry('worker-duplicate-entry-en')?.alias?.en)
      .toBe('/en/find-jobs-zurich/worker-override-claim-en');
    // The registry's "native" en path still carries the retired slug: it is
    // stale, not a page, so the active alias replaces it.
    expect(readEntry('worker-native-recovery-en')?.alias?.en)
      .toBe('/en/find-jobs-zurich/worker-override-claim-en');
  });

  it('does not treat a registry identity path as Worker recovery: the active alias replaces the stale prefix', () => {
    // The row's own en path ends in the requested slug, so the Worker's prefix
    // lookup would land on the request itself and fall to the section hub.
    expect(readEntry('worker-effective-direct-en')?.alias?.en)
      .toBe('/en/find-jobs-zurich/worker-override-claim-en');
    expect(readEntry('worker-effective-direct-en')?.en).toBeUndefined();
    const shadow = readEntry('identity-shadow-original');
    expect(shadow?.alias?.en).toBe('/en/find-jobs-zurich/identity-shadow-en');
    expect(shadow?.alias?.fr).toBe('/fr/trouver-emploi-zurich/identity-shadow-fr');
    expect(shadow?.en).toBeUndefined();
    expect(shadow?.fr).toBeUndefined();
    // DE is the real current slug of that job: the prefix stays, no alias.
    expect(shadow?.de).toBe('/de/jobs-in-zurich');
    expect(shadow?.alias?.de).toBeUndefined();
  });

  it('still resolves a registry path with a different last segment through the same-locale alias', () => {
    const entry = readEntry('translated-direct-old');
    expect(entry?.alias?.en).toBe('/en/find-jobs-zurich/translated-direct-en');
  });

  it('clears stale native recovery when a later store part replaces a candidate map', () => {
    expect(readEntry('worker-reset-candidate')?.alias?.en)
      .toBe('/en/find-jobs-zurich/worker-reset-route-en');
    // The final FR row is the identity path of the requested slug, and the DE
    // path of the other row ends in a slug that is current only in FR: neither
    // is a page in its own locale, so both receive the active alias.
    expect(readEntry('worker-reset-candidate')?.alias?.fr)
      .toBe('/fr/trouver-emploi-zurich/worker-reset-route-fr');
    expect(readEntry('worker-reset-native-target')?.alias?.de)
      .toBe('/de/jobs-in-zurich/worker-reset-target-de');
  });

  it('uses the stable SEO job order when a cross-locale bridge path has multiple claimants', () => {
    expect(readEntry('cross-foreign')?.alias?.it).toBe('/cerca-lavoro-zurigo/cross-z-it');
  });

  it('preserves real pages and omits ambiguous, automatic, or chained aliases', () => {
    expect(readEntry('real-old-v1')?.it).toBe('/cerca-lavoro-ticino');
    expect(readEntry('real-old-v1')?.alias?.it).toBeUndefined();
    expect(readEntry('ambiguous-old-v1')?.alias?.it).toBeUndefined();
    expect(readEntry('same-real-slug')?.alias).toBeUndefined();
    expect(readEntry('same-real-slug')?.it).toBe('/cerca-lavoro-ticino');
  });

  it('reports ambiguous canton destinations with concrete examples', () => {
    const line = activePluginLogs.find((item) => item.includes('active aliases: '));
    const payload = line?.match(/active aliases: (\{.*\}), heap=/)?.[1];
    expect(payload).toBeDefined();
    const stats = JSON.parse(payload!) as {
      ambiguousCantonGroups: number;
      ambiguousExamples: Array<{ locale: string; slug: string; targets: string[] }>;
    };
    expect(stats.ambiguousCantonGroups).toBeGreaterThan(0);
    expect(stats.ambiguousExamples).toContainEqual(expect.objectContaining({
      locale: 'it',
      slug: 'ambiguous-old-v1',
      targets: [
        '/cerca-lavoro-vaud/ambiguous-vd-it',
        '/cerca-lavoro-zurigo/ambiguous-zh-it',
      ],
    }));
  });

  it('maps the cippa previous IT slug to its current IT URL and removes the historical prefix', () => {
    const oldSlug = 'servizio-clienti-transport-specialista-cippa-trasporti-sa-chiasso';
    const entry = readEntry(oldSlug);
    expect(entry?.it).toBeUndefined();
    expect(entry?.alias?.it).toBe(
      '/cerca-lavoro-ticino/customer-service-transport-specialist-cippa-trasporti-sa-chiasso',
    );
    expect(readV2Entry(oldSlug)).toEqual(entry);
  });

  it('lets a current active slug win over a historical prefix', () => {
    const entry = readEntry('real-old-v1');
    expect(entry?.it).toBe('/cerca-lavoro-ticino');
    expect(entry?.alias?.it).toBeUndefined();
  });

  it('removes a historical prefix only for the locale receiving the alias', () => {
    const entry = readEntry('locale-prefix-legacy-v1');
    expect(entry?.alias?.en).toBe('/en/find-jobs-zurich/locale-prefix-current-en');
    expect(entry?.en).toBeUndefined();
    expect(entry?.it).toBe('/cerca-lavoro-zurigo');
    expect(entry?.de).toBe('/de/jobs-in-zurich');
    expect(entry?.fr).toBe('/fr/trouver-emploi-zurich');
  });

  it('overwrites the Sins historical DE prefix with the active Aargau section', () => {
    const slug = 'verkaufer-in-kassen-services-coop-genossenschaft-sins';
    expect(readEntry(slug)?.de).toBe('/de/jobs-im-aargau');
    expect(readV2Entry(slug)?.de).toBe('/de/jobs-im-aargau');
  });

  it('leaves the active prefix unchanged when two current jobs disagree', () => {
    expect(readEntry('shared-active-prefix-conflict')?.de).toBe('/de/jobs-in-zurich');
    const line = activePluginLogs.find((item) => item.includes('active prefixes='));
    const payload = line?.match(/active prefixes=(\{.*\})/)?.[1];
    expect(payload).toBeDefined();
    const stats = JSON.parse(payload!) as {
      changedByLocale: Record<string, number>;
      addedByLocale: Record<string, number>;
      nonRoutableGermanChanged: number;
      activeSlugPrefixConflict: number;
      conflictExamples: Array<{ locale: string; slug: string; prefixes: string[] }>;
      nonRoutableGermanDropped: number;
      nonRoutableGermanDroppedExamples: Array<{ slug: string; prefix: string }>;
    };
    expect(stats.changedByLocale).toEqual({ it: expect.any(Number), en: expect.any(Number), de: expect.any(Number), fr: expect.any(Number) });
    expect(stats.addedByLocale).toEqual({ it: expect.any(Number), en: expect.any(Number), de: expect.any(Number), fr: expect.any(Number) });
    expect(stats.changedByLocale.de).toBeGreaterThan(0);
    expect(stats.nonRoutableGermanChanged).toBeGreaterThan(0);
    expect(stats.activeSlugPrefixConflict).toBe(2);
    // An unknown legacy canton is dropped (no 301 to a 404) and stays traceable.
    expect(readEntry('unknown-canton-legacy-de')?.de).toBeUndefined();
    expect(stats.nonRoutableGermanDropped).toBeGreaterThan(0);
    expect(stats.nonRoutableGermanDroppedExamples).toContainEqual({
      slug: 'unknown-canton-legacy-de',
      prefix: '/de/jobs-im-atlantis',
    });
    expect(stats.conflictExamples).toContainEqual({
      locale: 'de',
      slug: 'shared-active-prefix-conflict',
      prefixes: ['/de/jobs-im-aargau', '/de/jobs-in-zurich'],
    });
  });

  it('keeps the v2 hash shard key and the canonical path builder matches the SEO path', () => {
    expect(fs.existsSync(path.join(tmp, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey('flat-old-v1')}.json`))).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'dist', 'job-canon', 'fl.json'))).toBe(false);
    expect(readShard('flat-old-v1')['flat-old-v1']).toBeDefined();
    expect(buildCanonicalJobDetailPath('it', { canton: 'ZH' }, 'parity-slug')).toBe('/cerca-lavoro-zurigo/parity-slug/');
    expect(buildCanonicalJobDetailPath('en', { canton: 'ZH' }, 'parity-slug')).toBe('/en/find-jobs-zurich/parity-slug/');
    expect(buildCanonicalJobDetailPath('de', { canton: 'ZH' }, 'parity-slug')).toBe('/de/jobs-in-zurich/parity-slug/');
    expect(buildCanonicalJobDetailPath('fr', { canton: 'ZH' }, 'parity-slug')).toBe('/fr/trouver-emploi-zurich/parity-slug/');
  });
});

describe('staged job-canon ordering handoff', () => {
  let root = '';
  let previousBuildLocale: string | undefined;
  let previousBuildStage: string | undefined;
  let previousOrderingHandoffPath: string | undefined;

  const sourceJob = (id: string, daysOld: number) => ({
    id,
    slug: `${id}-it`,
    slugByLocale: {
      it: `${id}-it`,
      en: `${id}-en`,
      de: `${id}-de`,
      fr: `${id}-fr`,
    },
    title: `Engineer ${id}`,
    company: 'Acme SA',
    canton: 'ZH',
    location: 'Zürich',
    datePosted: daysAgo(daysOld).slice(0, 10),
    firstSeenAt: daysAgo(daysOld - 1),
  });

  beforeEach(() => {
    previousBuildLocale = process.env.BUILD_LOCALE;
    previousBuildStage = process.env.BUILD_STAGE;
    previousOrderingHandoffPath = process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH;
    delete process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH;
    clearJobCanonOrderingFields();
    _resetJobsSeoPagesSignalForTests();
  });

  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = '';
    clearJobCanonOrderingFields();
    _resetJobsSeoPagesSignalForTests();
    if (previousBuildLocale === undefined) delete process.env.BUILD_LOCALE;
    else process.env.BUILD_LOCALE = previousBuildLocale;
    if (previousBuildStage === undefined) delete process.env.BUILD_STAGE;
    else process.env.BUILD_STAGE = previousBuildStage;
    if (previousOrderingHandoffPath === undefined) delete process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH;
    else process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = previousOrderingHandoffPath;
  });

  it.each([
    { name: 'all-locale SSG', buildLocale: undefined, buildStage: 'ssg' },
    { name: 'BUILD_LOCALE=it single build', buildLocale: 'it', buildStage: 'single' },
    { name: 'BUILD_LOCALE=it staged SSG', buildLocale: 'it', buildStage: 'ssg' },
  ])('skips Worker map generation for $name when data/jobs.json is absent', async ({ buildLocale, buildStage }) => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-no-jobs-owner-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    setJobCanonOrderingFields([{ id: 'stale-in-memory-ordering', datePosted: daysAgo(2) }]);
    process.env.BUILD_STAGE = buildStage;
    if (buildLocale === undefined) delete process.env.BUILD_LOCALE;
    else process.env.BUILD_LOCALE = buildLocale;

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const workerPlugin = jobCanonRedirectMapPlugin(root);
      (workerPlugin.buildStart as () => void).call(workerPlugin);
      await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);

      expect(logSpy).toHaveBeenCalledWith(
        '[job-canon-redirect-map] data/jobs.json missing; skipping Worker map generation',
      );
      expect(getJobCanonOrderingFields()).toBeNull();
      expect(fs.existsSync(path.join(root, '.cache', 'job-canon-ordering-fields.json'))).toBe(false);
      expect(fs.existsSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'))).toBe(false);
      expect(fs.existsSync(path.join(root, 'dist', 'job-canon'))).toBe(false);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('runs all-locale SSG from the bundle handoff file after process memory is cleared', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-staged-ordering-'));
    const jobs = [sourceJob('order-older', 42), sourceJob('order-newer', 12)];
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify(jobs));
    process.env.BUILD_STAGE = 'bundle';
    delete process.env.BUILD_LOCALE;
    const handoffPath = path.join(root, '.cache', 'job-canon-ordering-fields.json');
    process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = handoffPath;

    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    const artifact = JSON.parse(fs.readFileSync(handoffPath, 'utf8')) as Array<[string, Record<string, unknown>]>;
    // The handoff uses the same durable winner order as active detail route
    // ownership, independent of source array order.
    expect(artifact.map(([id]) => id)).toEqual(['order-newer', 'order-older']);
    expect(artifact.every(([, fields]) =>
      Object.keys(fields).every((key) => ['datePosted', 'firstSeenAt'].includes(key)))).toBe(true);

    const slugMapPath = path.join(root, 'dist/data/jobs-slug-map.json');
    const publicRows = JSON.parse(fs.readFileSync(slugMapPath, 'utf8')) as ActiveJobSlugMapRow[];
    expect(publicRows.every((row) => row.datePosted === undefined && row.firstSeenAt === undefined)).toBe(true);

    // Recreate the bundle->SSG process boundary: no live module Map survives,
    // so success proves the SSG plugin restored the ordering from the file.
    clearJobCanonOrderingFields();
    writeAllKnownJobSlugs({}, root);
    process.env.BUILD_STAGE = 'ssg';

    const workerPlugin = jobCanonRedirectMapPlugin(root);
    await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);

    expect(fs.existsSync(path.join(root, 'dist/job-canon'))).toBe(true);
  });

  it('streams active slug-map rows and keeps bucket output stable when source order changes', async () => {
    delete process.env.BUILD_LOCALE;
    process.env.BUILD_STAGE = 'single';
    const older = sourceJob('stream-older', 42);
    const newer = sourceJob('stream-newer', 12);
    const rows = [older, newer].map((job) => ({
      ...job,
      slugByLocale: {
        it: `${job.id}-it`,
        en: 'stream-shared-en',
        de: `${job.id}-de`,
        fr: `${job.id}-fr`,
      },
    }));
    const foreignSlug = 'stream-shared-en';
    const expectedTarget = buildCanonicalJobDetailPath('it', rows[1], `${newer.id}-it`, 'ZH');

    const emitForOrder = async (orderedRows: typeof rows): Promise<string> => {
      const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-streamed-input-'));
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        fs.mkdirSync(path.join(runRoot, 'data'), { recursive: true });
        fs.writeFileSync(path.join(runRoot, 'data/jobs.json'), '[]');
        fs.mkdirSync(path.join(runRoot, 'dist/data'), { recursive: true });
        const publicRows = orderedRows.map(({ datePosted: _datePosted, firstSeenAt: _firstSeenAt, ...job }) => job);
        fs.writeFileSync(path.join(runRoot, 'dist/data/jobs-slug-map.json'), JSON.stringify(publicRows));
        writeAllKnownJobSlugs({}, runRoot);
        setJobCanonOrderingFields(orderedRows);

        const workerPlugin = jobCanonRedirectMapPlugin(runRoot);
        await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);

        const relativeFile = `${jobCanonV2ShardKey(foreignSlug)}.json`;
        const shardPath = path.join(runRoot, 'dist/job-canon/v2', relativeFile);
        const shardBytes = fs.readFileSync(shardPath);
        const shard = JSON.parse(shardBytes.toString('utf8')) as Record<string, { alias?: Record<string, string> }>;
        const aliases = shard[foreignSlug]?.alias ?? {};
        expect(aliases.it).toBe(expectedTarget.replace(/\/+$/, ''));
        expect(Object.keys(aliases).sort()).toEqual(['de', 'fr', 'it']);
        expect(new Set(Object.values(aliases)).size).toBe(Object.keys(aliases).length);
        return fs.readFileSync(path.join(runRoot, 'dist/job-canon/manifest.json'), 'utf8');
      } finally {
        logSpy.mockRestore();
        clearJobCanonOrderingFields();
        fs.rmSync(runRoot, { recursive: true, force: true });
      }
    };

    expect(await emitForOrder(rows)).toBe(await emitForOrder([...rows].reverse()));
  });

  it('writes the current section prefix for active slugs after a canton transfer', async () => {
    delete process.env.BUILD_LOCALE;
    process.env.BUILD_STAGE = 'single';
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-active-prefix-transfer-'));
    const previousCanton = 'TI';
    const currentCanton = 'ZH';
    const transferred = {
      ...sourceJob('synthetic-active-transfer', 23),
      canton: currentCanton,
      company: 'Synthetic Employer',
      location: 'Synthetic Location',
    };
    const locales = ['it', 'en', 'de', 'fr'] as const;
    const legacyRegistry: Record<string, Record<string, string>> = {};
    const sectionPrefix = (canonicalPath: string): string => {
      const segments = canonicalPath.replace(/\/+$/, '').split('/').filter(Boolean);
      return `/${segments.slice(0, -1).join('/')}`;
    };
    for (const locale of locales) {
      const slug = transferred.slugByLocale[locale];
      legacyRegistry[slug] = {
        [locale]: buildCanonicalJobDetailPath(
          locale,
          { canton: previousCanton },
          slug,
        ),
      };
    }

    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
    fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
    const { datePosted: _datePosted, firstSeenAt: _firstSeenAt, ...publicJob } = transferred;
    fs.writeFileSync(
      path.join(root, 'dist', 'data', 'jobs-slug-map.json'),
      JSON.stringify([publicJob]),
    );
    writeAllKnownJobSlugs(legacyRegistry, root);
    setJobCanonOrderingFields([transferred]);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const workerPlugin = jobCanonRedirectMapPlugin(root);
      await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);

      for (const locale of locales) {
        const slug = transferred.slugByLocale[locale];
        const currentPath = buildCanonicalJobDetailPath(locale, transferred, slug, currentCanton);
        const previousPath = buildCanonicalJobDetailPath(locale, { canton: previousCanton }, slug);
        const expectedPrefix = sectionPrefix(currentPath);
        expect(expectedPrefix).not.toBe(sectionPrefix(previousPath));

        const v2Path = path.join(root, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey(slug)}.json`);
        const v2 = JSON.parse(fs.readFileSync(v2Path, 'utf8')) as Record<string, Record<string, string>>;
        expect(v2[slug][locale]).toBe(expectedPrefix);
      }
    } finally {
      logSpy.mockRestore();
    }
  });

  it('publishes the archive section of an expired page (expired-route) over the registry prefix, never over an active page', async () => {
    delete process.env.BUILD_LOCALE;
    process.env.BUILD_STAGE = 'single';
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-expired-route-'));
    const locales = ['en', 'de', 'fr'] as const;
    // Registry written once under Basel; the archive (and the page) say Lucerne.
    const archiveSlug = 'synthetic-archive-seller';
    const archiveFixedSlug = 'pedophile-exemple-12345';
    const legitimateSlug = 'murder-investigator-example-lucerne';
    const sharedSlug = 'synthetic-shared-slug';
    const registry: Record<string, Record<string, string>> = {};
    for (const slug of [archiveSlug, archiveFixedSlug, legitimateSlug, sharedSlug]) {
      registry[slug] = Object.fromEntries(
        locales.map((locale) => [locale, buildCanonicalJobDetailPath(locale, 'BS', slug)]),
      );
    }
    // A current job owns `sharedSlug` in EN under Zurich: its prefix always wins.
    const activeJob = {
      ...sourceJob('expired-route-active', 4),
      slugByLocale: { it: 'expired-route-active-it', en: sharedSlug, de: 'expired-route-active-de', fr: 'expired-route-active-fr' },
    };
    const ledger = new Map<string, string>();
    for (const locale of locales) {
      ledger.set(expiredRouteLedgerKey(locale, archiveSlug), expiredRoutePrefix(buildCanonicalJobDetailPath(locale, 'LU', archiveSlug)));
      ledger.set(expiredRouteLedgerKey(locale, sharedSlug), expiredRoutePrefix(buildCanonicalJobDetailPath(locale, 'LU', sharedSlug)));
    }

    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
    fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
    const { datePosted: _datePosted, firstSeenAt: _firstSeenAt, ...publicJob } = activeJob;
    fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), JSON.stringify([publicJob]));
    writeAllKnownJobSlugs(registry, root);
    setJobCanonOrderingFields([activeJob]);
    setExpiredRoutePrefixes(ledger);
    const aliasTarget = buildCanonicalJobDetailPath('en', 'TI', 'verified-clean-archive');
    setExpiredOffensiveAliases(new Map([
      [expiredRouteLedgerKey('en', archiveFixedSlug), aliasTarget],
      [expiredRouteLedgerKey('en', sharedSlug), aliasTarget],
    ]), new Set([buildCanonicalJobDetailPath('en', 'BS', legitimateSlug)]));

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const workerPlugin = jobCanonRedirectMapPlugin(root);
      await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);

      const readPrefix = (slug: string, locale: string): string | undefined => {
        const v2Path = path.join(root, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey(slug)}.json`);
        const v2 = JSON.parse(fs.readFileSync(v2Path, 'utf8')) as Record<string, Record<string, string>>;
        return v2[slug]?.[locale];
      };
      for (const locale of locales) {
        const lucerne = expiredRoutePrefix(buildCanonicalJobDetailPath(locale, 'LU', archiveSlug));
        const basel = expiredRoutePrefix(buildCanonicalJobDetailPath(locale, 'BS', archiveSlug));
        expect(lucerne).not.toBe(basel);
        // The archive section replaces the registry one: what the page and the Worker agree on.
        expect(readPrefix(archiveSlug, locale)).toBe(lucerne);
        // No locale can re-emit the unsafe historical leaf as a prefix target.
        expect(readPrefix(archiveFixedSlug, locale)).toBeUndefined();
      }
      const aliasPath = path.join(root, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey(archiveFixedSlug)}.json`);
      const aliasMap = JSON.parse(fs.readFileSync(aliasPath, 'utf8'));
      expect(jobCanonTarget(aliasMap[archiveFixedSlug], archiveFixedSlug, 'en')).toBe(aliasTarget);
      expect(readPrefix(legitimateSlug, 'en')).toBe('/en/find-jobs-basel');
      // The active page's section prevails over the archive's in the locale it owns.
      const activeEn = expiredRoutePrefix(buildCanonicalJobDetailPath('en', activeJob, sharedSlug, 'ZH'));
      expect(readPrefix(sharedSlug, 'en')).toBe(activeEn);
      expect(readPrefix(sharedSlug, 'en')).not.toBe(expiredRoutePrefix(buildCanonicalJobDetailPath('en', 'LU', sharedSlug)));
      // The other locales have no active owner: the archive section applies.
      expect(readPrefix(sharedSlug, 'de')).toBe(expiredRoutePrefix(buildCanonicalJobDetailPath('de', 'LU', sharedSlug)));
    } finally {
      logSpy.mockRestore();
      setExpiredOffensiveAliases(null);
      setExpiredRoutePrefixes(null);
    }
  });

  it('puts a master-slug redirect in place of the archive section of the same address', async () => {
    delete process.env.BUILD_LOCALE;
    process.env.BUILD_STAGE = 'single';
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-master-expired-'));
    const slug = 'synthetic-republished-seller';
    const registry = { [slug]: Object.fromEntries((['en', 'de'] as const).map(
      (locale) => [locale, buildCanonicalJobDetailPath(locale, 'BS', slug)],
    )) };
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
    fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), '[]');
    writeAllKnownJobSlugs(registry, root);
    setJobCanonOrderingFields([]);
    const archive = (locale: 'en' | 'de') => expiredRoutePrefix(buildCanonicalJobDetailPath(locale, 'LU', slug));
    setExpiredRoutePrefixes(new Map((['en', 'de'] as const).map(
      (locale) => [expiredRouteLedgerKey(locale, slug), archive(locale)],
    )));
    const target = buildCanonicalJobDetailPath('en', 'LU', 'synthetic-open-seller');
    setMasterSlugRedirects(new Map([[`en\u0000${slug}`, { locale: 'en', slug, targetPath: target }]]));

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const workerPlugin = jobCanonRedirectMapPlugin(root);
      await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);
      const entry = JSON.parse(fs.readFileSync(
        path.join(root, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey(slug)}.json`), 'utf8',
      ))[slug];
      // The open posting wins over the closed one's section; elsewhere the archive stays.
      expect(entry.en).toBeUndefined();
      expect(jobCanonTarget(entry, slug, 'en')).toBe(target);
      expect(entry.de).toBe(archive('de'));
    } finally {
      logSpy.mockRestore();
      setMasterSlugRedirects(null);
      setExpiredRoutePrefixes(null);
    }
  });

  it('keeps active slug-map parsing item-wise and sorts only the current bucket in memory', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'build-plugins/jobCanonRedirectMapPlugin.ts'),
      'utf8',
    );
    expect(source).toContain('for (const rawJob of iterateJsonArrayFile(slugMapPath))');
    expect(source).not.toContain('readJsonFile(slugMapPath)');
    expect(source).toContain('bucketJobs.sort(compareActiveJobsByStableOrder)');
  });

  it('fails closed with a named error when a public slug-map ID is absent from the handoff', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-staged-mismatch-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist/data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/jobs.json'), '[]');
    fs.writeFileSync(path.join(root, 'dist/data/jobs-slug-map.json'), JSON.stringify([
      { id: 'missing-ordering-id', slug: 'missing-ordering-id' },
    ]));
    writeAllKnownJobSlugs({}, root);
    setJobCanonOrderingFields([{ id: 'other-id', datePosted: daysAgo(5) }]);
    const handoffPath = path.join(root, '.cache', 'job-canon-ordering-fields.json');
    fs.mkdirSync(path.dirname(handoffPath), { recursive: true });
    fs.writeFileSync(handoffPath, serializeJobCanonOrderingFields());
    process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = handoffPath;
    clearJobCanonOrderingFields();
    process.env.BUILD_STAGE = 'ssg';
    delete process.env.BUILD_LOCALE;

    const workerPlugin = jobCanonRedirectMapPlugin(root);
    await expect((workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin))
      .rejects.toThrow('slug map and build handoff do not match');
  });

  it('fails closed with a named error when the SSG handoff is missing', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-staged-missing-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist/data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/jobs.json'), '[]');
    fs.writeFileSync(path.join(root, 'dist/data/jobs-slug-map.json'), '[]');
    process.env.BUILD_STAGE = 'ssg';
    delete process.env.BUILD_LOCALE;

    const workerPlugin = jobCanonRedirectMapPlugin(root);
    await expect((workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin))
      .rejects.toThrow('BUILD_JOB_CANON_ORDERING_HANDOFF_PATH');

    const missingPath = path.join(root, '.cache', 'job-canon-ordering-fields.json');
    process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = missingPath;
    await expect((workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin))
      .rejects.toThrow(`ordering fields handoff missing at ${missingPath}`);
  });

  it('keeps staged IT SSG fail-closed when jobs exist but the ordering handoff is missing', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-staged-it-missing-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/jobs.json'), '[]');
    process.env.BUILD_STAGE = 'ssg';
    process.env.BUILD_LOCALE = 'it';

    const workerPlugin = jobCanonRedirectMapPlugin(root);
    const buildStart = workerPlugin.buildStart as () => void;
    expect(() => buildStart.call(workerPlugin)).toThrow('BUILD_JOB_CANON_ORDERING_HANDOFF_PATH');

    const missingPath = path.join(root, '.cache', 'job-canon-ordering-fields.json');
    process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = missingPath;
    expect(() => buildStart.call(workerPlugin)).toThrow(`ordering fields handoff missing at ${missingPath}`);
  });

  it('keeps single-process builds on their in-memory ordering fields', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-single-ordering-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist/data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/jobs.json'), '[]');
    const row = {
      id: 'single-process-job',
      slug: 'single-process-job-it',
      slugByLocale: {
        it: 'single-process-job-it', en: 'single-process-job-en',
        de: 'single-process-job-de', fr: 'single-process-job-fr',
      },
      canton: 'ZH',
    } as ActiveJobSlugMapRow;
    fs.writeFileSync(path.join(root, 'dist/data/jobs-slug-map.json'), JSON.stringify([row]));
    writeAllKnownJobSlugs({}, root);
    setJobCanonOrderingFields([{ id: row.id, datePosted: daysAgo(4) }]);
    const handoffPath = path.join(root, '.cache', 'job-canon-ordering-fields.json');
    fs.mkdirSync(path.dirname(handoffPath), { recursive: true });
    fs.writeFileSync(handoffPath, 'must not be read by a single build');
    process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = handoffPath;
    process.env.BUILD_STAGE = 'single';
    delete process.env.BUILD_LOCALE;

    const workerPlugin = jobCanonRedirectMapPlugin(root);
    await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);

    expect(fs.existsSync(path.join(root, 'dist/job-canon'))).toBe(true);
    expect(fs.readFileSync(handoffPath, 'utf8')).toBe('must not be read by a single build');
  });
});

describe('job canon bridge path planning and PR-B classification', () => {
  const active = {
    id: 'owner',
    slug: 'owner-it',
    canton: 'ZH',
    slugByLocale: { it: 'owner-it', en: 'owner-en', de: 'owner-de', fr: 'owner-fr' },
    previousSlugs: ['flat-old'],
    previousSlugsByLocale: { en: ['old-en', 'worker-owned', 'reserved-hub', 'azienda-acme'] },
  } satisfies ActiveJobSlugMapRow;

  it('skips unsafe previous-slug and legacy-TI bridge paths before classification', () => {
    const job = {
      id: 'unsafe-bridge-owner',
      slug: 'current-it',
      canton: 'ZH',
      slugByLocale: { it: 'current-it', en: 'current-en', de: 'current-de', fr: 'current-fr' },
      previousSlugsByLocale: { en: ['unsafe-slug', 'safe-slug'] },
    } satisfies ActiveJobSlugMapRow;

    const checkedPaths: string[] = [];
    const plan = buildActiveJobBridgePathPlan([job], {
      winners: {},
      reservedHubSlugs: new Set(),
      canEmitBridgePath: (_locale, bridgePath) => {
        checkedPaths.push(bridgePath);
        return !bridgePath.includes('/unsafe-slug/');
      },
    });

    expect(checkedPaths).toEqual(expect.arrayContaining([
      '/en/find-jobs-zurich/unsafe-slug/',
      '/en/find-jobs-ticino/unsafe-slug/',
    ]));
    expect(plan.bridgePaths.some((bridge) => bridge.slug === 'unsafe-slug')).toBe(false);
    expect(plan.bridgePaths.some((bridge) => bridge.slug === 'safe-slug')).toBe(true);
  });

  it('uses the shared canonical path for normalized previous-slug and cross-locale candidates', () => {
    const job = {
      id: 'normalized-bridge-owner',
      slug: 'current-it',
      canton: 'ZH',
      slugByLocale: { it: 'current-it', en: 'current-en', de: 'current-de', fr: 'current-fr' },
      previousSlugsByLocale: { en: [' old-en '] },
    } satisfies ActiveJobSlugMapRow;
    const plan = buildActiveJobBridgePathPlan([job], {
      winners: {},
      reservedHubSlugs: new Set(),
    });

    const previous = plan.bridgePaths.find((bridge) =>
      bridge.kind === 'previousSlug' && bridge.locale === 'en' && bridge.slug === ' old-en ',
    );
    const legacyTiMirror = plan.bridgePaths.find((bridge) =>
      bridge.kind === 'legacyTiMirror' && bridge.locale === 'en' && bridge.slug === ' old-en ',
    );
    const crossLocale = plan.bridgePaths.find((bridge) =>
      bridge.kind === 'crossLocale' && bridge.locale === 'it' && bridge.slug === ' old-en ',
    );

    expect(previous?.path).toBe(buildCanonicalJobDetailPath('en', job, ' old-en ', 'ZH'));
    expect(legacyTiMirror?.path).toBe(buildCanonicalJobDetailPath('en', 'TI', ' old-en '));
    expect(crossLocale?.path).toBe(buildCanonicalJobDetailPath('it', 'TI', ' old-en '));
  });

  it('leaves a previously claimed canonical page out of the retained bridge inventory', () => {
    const job = {
      id: 'bridge-owner',
      slug: 'current-it',
      canton: 'GE',
      slugByLocale: { it: 'current-it', en: 'current-en', de: 'current-de', fr: 'current-fr' },
      previousSlugsByLocale: { it: ['owned-canonical-page'] },
    } satisfies ActiveJobSlugMapRow;
    const ownedCanonicalPath = buildCanonicalJobDetailPath('it', job, 'owned-canonical-page', 'GE');
    const plan = buildActiveJobBridgePathPlan([job], {
      winners: {},
      reservedHubSlugs: new Set(),
      canEmitBridgePath: (_locale, candidatePath) => candidatePath !== ownedCanonicalPath,
    });

    expect(plan.bridgePaths.some((bridge) =>
      bridge.kind === 'previousSlug' && bridge.path === ownedCanonicalPath,
    )).toBe(false);
  });

  it('keeps index-only bridge candidates when the optional flat sibling is unsafe', () => {
    const distDir = path.join(os.tmpdir(), 'active-bridge-index-only-dist');
    const oldSlug = 'a'.repeat(255);
    const job = {
      id: 'index-only-bridge-owner',
      slug: 'current-it',
      canton: 'ZH',
      slugByLocale: { it: 'current-it', en: 'current-en', de: 'current-de', fr: 'current-fr' },
      previousSlugsByLocale: { en: [oldSlug] },
    } satisfies ActiveJobSlugMapRow;
    const candidatePath = buildCanonicalJobDetailPath('en', job, oldSlug, 'ZH');

    expect(getSafeDistPageTargets(distDir, candidatePath, { includeFlat: false })).not.toBeNull();
    expect(getSafeDistPageTargets(distDir, candidatePath)).toBeNull();

    const plan = buildActiveJobBridgePathPlan([job], {
      winners: {},
      reservedHubSlugs: new Set(),
      canEmitBridgePath: (locale, path) => locale === 'en'
        && Boolean(getSafeDistPageTargets(distDir, path, { includeFlat: false })),
    });

    expect(plan.bridgePaths.some((bridge) => bridge.locale === 'en' && bridge.path === candidatePath)).toBe(true);
  });

  it('keeps a retained bridge when only its optional flat sibling exceeds filesystem limits', () => {
    const distDir = path.join(os.tmpdir(), 'job-canon-safe-bridge-dist');
    const canonicalPath = `/en/find-jobs-zurich/${'a'.repeat(255)}/`;

    expect(getSafeDistPageTargets(distDir, canonicalPath, { includeFlat: false })).not.toBeNull();
    expect(getSafeDistPageTargets(distDir, canonicalPath)).toBeNull();
    expect(isRetainedBridgePathSafeToEmit(distDir, canonicalPath, () => false, () => true)).toBe(true);

    const unsafeCanonicalPath = `/en/find-jobs-zurich/${'a'.repeat(256)}/`;
    expect(getSafeDistPageTargets(distDir, unsafeCanonicalPath, { includeFlat: false })).toBeNull();
    expect(isRetainedBridgePathSafeToEmit(distDir, unsafeCanonicalPath, () => false, () => true)).toBe(false);
  });

  it('matches the cross-locale emitter predicate and creates legacy-TI mirror paths', () => {
    const plan = buildActiveJobBridgePathPlan([active], {
      winners: {},
      reservedHubSlugs: new Set(['reserved-hub']),
      workerWouldRecover: (_locale, slug) => slug === 'worker-owned',
    });
    const exact = (kind: string, locale: string, slug: string, path: string, target: string) =>
      plan.bridgePaths.some((bridge) => bridge.kind === kind && bridge.locale === locale
        && bridge.slug === slug && bridge.path === path && bridge.targetPath === target);

    expect(exact('legacyTiMirror', 'it', 'flat-old', '/cerca-lavoro-ticino/flat-old/', '/cerca-lavoro-zurigo/owner-it/')).toBe(true);
    expect(exact('crossLocale', 'it', 'owner-en', '/cerca-lavoro-ticino/owner-en/', '/cerca-lavoro-zurigo/owner-it/')).toBe(true);
    expect(exact('crossLocale', 'it', 'old-en', '/cerca-lavoro-ticino/old-en/', '/cerca-lavoro-zurigo/owner-it/')).toBe(true);
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'crossLocale' && bridge.locale === 'it' && bridge.slug === 'owner-it')).toBe(false);
    expect(plan.bridgePaths.some((bridge) => bridge.slug === 'reserved-hub')).toBe(false);
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'crossLocale' && bridge.slug === 'worker-owned')).toBe(false);
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'crossLocale' && bridge.locale === 'it' && bridge.slug === 'azienda-acme')).toBe(false);
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'crossLocale' && bridge.slug === 'flat-old')).toBe(false);
  });

  it('requires the exact planned owner for a colliding legacy-TI output and keeps non-exact Worker routes', () => {
    const tiOwner = {
      id: 'ti-owner',
      slug: 'ti-current',
      canton: 'TI',
      slugByLocale: { it: 'ti-current', en: 'ti-owner-en' },
      previousSlugsByLocale: { en: ['shared-old'] },
    } satisfies ActiveJobSlugMapRow;
    const nonTiOwner = {
      id: 'non-ti-owner',
      slug: 'zh-current',
      canton: 'ZH',
      slugByLocale: { it: 'zh-current', en: 'zh-owner-en' },
      previousSlugsByLocale: { en: ['shared-old'] },
    } satisfies ActiveJobSlugMapRow;
    const plan = buildActiveJobBridgePathPlan([tiOwner, nonTiOwner], {
      winners: {},
      reservedHubSlugs: new Set(),
    });
    const sharedLegacyTiPath = buildCanonicalJobDetailPath('en', 'TI', 'shared-old');
    const plannedMirror = plan.bridgePaths.find((bridge) =>
      bridge.path === sharedLegacyTiPath && bridge.kind === 'legacyTiMirror',
    );
    const earlierTiPreviousSlug = {
      path: sharedLegacyTiPath,
      locale: 'en',
      slug: 'shared-old',
      targetPath: buildCanonicalJobDetailPath('en', tiOwner, 'ti-owner-en', 'TI'),
      kind: 'previousSlug',
      canton: 'TI',
      sourceJobIdentifier: 'ti-owner',
    } as const;

    expect(plannedMirror).toMatchObject({
      kind: 'legacyTiMirror',
      sourceJobIdentifier: 'non-ti-owner',
      path: sharedLegacyTiPath,
    });
    expect(isPlannedJobCanonBridgeOwner(plannedMirror, earlierTiPreviousSlug)).toBe(false);
    expect(isPlannedJobCanonBridgeOwner(plannedMirror, plannedMirror!)).toBe(true);

    const exactWorkerTarget = classifyBridgePathsFromFinalWorkerMap(
      [plannedMirror!],
      new Map([['shared-old', { alias: { en: plannedMirror!.targetPath } }]]),
      new Set(['non-ti-owner']),
    );
    expect(exactWorkerTarget.removable.has(sharedLegacyTiPath)).toBe(true);

    const workerRedirectsElsewhere = classifyBridgePathsFromFinalWorkerMap(
      [plannedMirror!],
      new Map([['shared-old', { alias: { en: '/en/find-jobs-bern/other-owner/' } }]]),
      new Set(['non-ti-owner']),
    );
    expect(workerRedirectsElsewhere.keepBridge.get(sharedLegacyTiPath)).toBe('targetMismatch');
  });

  it('plans only bridges whose source locale has an emitted active canonical page', () => {
    const job = {
      id: 'owner-page-filter',
      slug: 'owner-it',
      canton: 'ZH',
      slugByLocale: { it: 'owner-it', en: 'owner-en', de: 'owner-de', fr: 'owner-fr' },
      previousSlugsByLocale: { en: ['old-en'] },
    } satisfies ActiveJobSlugMapRow;
    const plan = buildActiveJobBridgePathPlan([job], {
      winners: {},
      reservedHubSlugs: new Set(),
      isActivePageEmitted: (locale) => locale !== 'en',
    });

    expect(plan.bridgePaths.some((bridge) => bridge.locale === 'en' && bridge.slug === 'old-en')).toBe(false);
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'legacyTiMirror' && bridge.locale === 'en')).toBe(false);
    expect(plan.bridgePaths.some((bridge) =>
      bridge.kind === 'crossLocale' && bridge.locale === 'it' && bridge.slug === 'old-en',
    )).toBe(true);
  });

  it('treats a flat slug duplicated in a locale list as locale-aware, not legacy flat', () => {
    const overlap = {
      ...active,
      previousSlugs: ['flat-overlap'],
      previousSlugsByLocale: { en: ['flat-overlap'] },
    } satisfies ActiveJobSlugMapRow;
    const plan = buildActiveJobBridgePathPlan([overlap], { winners: {}, reservedHubSlugs: new Set() });
    expect(plan.bridgePaths
      .filter((bridge) => bridge.kind === 'previousSlug' && bridge.slug === 'flat-overlap')
      .map((bridge) => bridge.locale)
      .sort()).toEqual(['en']);
    expect(plan.bridgePaths
      .filter((bridge) => bridge.kind === 'legacyTiMirror' && bridge.slug === 'flat-overlap')
      .map((bridge) => bridge.locale)
      .sort()).toEqual(['en']);
  });

  it('applies active-prefix precedence before deciding whether an alias is exact', () => {
    const currentOwner = {
      id: 'current-owner',
      slug: 'current-it',
      canton: 'ZH',
      slugByLocale: { it: 'current-it', en: 'current-en', de: 'shared-current', fr: 'current-fr' },
    } satisfies ActiveJobSlugMapRow;
    const previousOwner = {
      id: 'previous-owner',
      slug: 'previous-it',
      canton: 'TI',
      slugByLocale: { it: 'previous-it', en: 'previous-en', de: 'previous-de', fr: 'previous-fr' },
      previousSlugsByLocale: { de: ['shared-current'] },
    } satisfies ActiveJobSlugMapRow;
    const plan = buildActiveJobBridgePathPlan(
      [currentOwner, previousOwner],
      { winners: {}, reservedHubSlugs: new Set() },
    );
    const bridge = plan.bridgePaths.find((candidate) =>
      candidate.kind === 'previousSlug' && candidate.locale === 'de' && candidate.slug === 'shared-current');
    expect(bridge).toBeDefined();
    expect(plan.activePrefixByLocaleSlug.get('de\u0000shared-current')).toBe('/de/jobs-in-zurich');

    const entry: JobCanonEntryLike = {
      alias: { de: bridge!.targetPath.replace(/\/$/, '') },
    };
    entry.de = plan.activePrefixByLocaleSlug.get('de\u0000shared-current')!;
    const classification = classifyBridgePaths(
      [bridge!],
      new Map([['shared-current', entry]]),
      new Set(),
      plan.activeRouteSlugKeys,
    );
    expect(classification.removable.has(bridge!.path)).toBe(false);
    expect(classification.keepBridge.get(bridge!.path)).toBe('exactPrefix');

    const conflictingOwner = {
      id: 'conflicting-owner',
      slug: 'conflicting-it',
      canton: 'GE',
      slugByLocale: { it: 'conflicting-it', en: 'conflicting-en', de: 'shared-current', fr: 'conflicting-fr' },
    } satisfies ActiveJobSlugMapRow;
    const conflictPlan = buildActiveJobBridgePathPlan(
      [currentOwner, conflictingOwner, previousOwner],
      { winners: {}, reservedHubSlugs: new Set() },
    );
    expect(conflictPlan.activePrefixByLocaleSlug.get('de\u0000shared-current')).toBeNull();
  });

  it('streams the same alias destinations as the bridge-path reference planner', () => {
    const options = {
      winners: {},
      reservedHubSlugs: new Set(['reserved-hub']),
      workerWouldRecover: (_locale: string, slug: string) => slug === 'worker-owned',
    };
    const jobs: ActiveJobSlugMapRow[] = [
      active,
      {
        id: 'ti-old-claim',
        slug: 'ti-current-it',
        canton: 'TI',
        slugByLocale: { it: 'ti-current-it', en: 'ti-current-en', de: 'ti-current-de', fr: 'ti-current-fr' },
        previousSlugsByLocale: { it: ['shared-ti-old'] },
      },
      {
        id: 'zh-old-claim',
        slug: 'zh-current-it',
        canton: 'ZH',
        slugByLocale: { it: 'zh-current-it', en: 'zh-current-en', de: 'zh-current-de', fr: 'zh-current-fr' },
        previousSlugsByLocale: { it: ['shared-ti-old'] },
      },
    ];
    const bridgePlan = buildActiveJobBridgePathPlan(jobs, options);
    const expected = planActiveJobCanonAliases(bridgePlan, () => undefined).aliases
      .map(({ slug, locale, targetPath }) => `${locale}\u0000${slug}\u0000${targetPath.replace(/\/+$/, '')}`)
      .sort();
    const actual: string[] = [];
    emitActiveJobCanonAliases(jobs, {
      ...options,
      entryForSlug: () => undefined,
      emitAlias: (slug, locale, targetPath) => actual.push(`${locale}\u0000${slug}\u0000${targetPath}`),
    });
    expect(actual.sort()).toEqual(expected);
  });

  it('keeps an active current-slug TI mirror ahead of a stale previous-slug mirror', () => {
    const current = {
      id: 'a-current',
      slug: 'current-it-slug',
      canton: 'GE',
      slugByLocale: { it: 'current-it-slug', en: 'current-en-slug', de: 'current-de-slug', fr: 'current-fr-slug' },
    } satisfies ActiveJobSlugMapRow;
    const stale = {
      id: 'b-stale',
      slug: 'stale-it-slug',
      canton: 'ZH',
      slugByLocale: { it: 'stale-it-slug', en: 'stale-en-slug', de: 'stale-de-slug', fr: 'stale-fr-slug' },
      previousSlugsByLocale: { it: ['current-it-slug'] },
    } satisfies ActiveJobSlugMapRow;
    const plan = buildActiveJobBridgePathPlan([current, stale], { winners: {}, reservedHubSlugs: new Set() });
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'legacyTiMirror'
      && bridge.locale === 'it' && bridge.slug === 'current-it-slug')).toBe(false);
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'previousSlug'
      && bridge.locale === 'it' && bridge.slug === 'current-it-slug'
      && bridge.path === '/cerca-lavoro-zurigo/current-it-slug/')).toBe(true);
  });

  it('plans no legacy TI mirror when an active page owns the old path, even if the path is not emittable', () => {
    const activeOwner = {
      id: 'b-active-owner',
      slug: 'taken-it',
      canton: 'ZH',
      slugByLocale: { it: 'taken-it', en: 'taken-en', de: 'taken-de', fr: 'taken-fr' },
    } satisfies ActiveJobSlugMapRow;
    const aliasing = {
      id: 'a-aliasing',
      slug: 'current-it',
      canton: 'ZH',
      slugByLocale: { it: 'current-it', en: 'current-en', de: 'current-de', fr: 'current-fr' },
      previousSlugsByLocale: { en: ['taken-en', 'free-en'] },
    } satisfies ActiveJobSlugMapRow;
    const activePath = buildCanonicalJobDetailPath('en', aliasing, 'taken-en', 'ZH');
    const plan = buildActiveJobBridgePathPlan([activeOwner, aliasing], {
      winners: {},
      reservedHubSlugs: new Set(),
      // the active page already claimed its path, so the old-path bridge is not emittable
      canEmitBridgePath: (_locale, candidatePath) => candidatePath !== activePath,
    });
    expect(plan.bridgePaths.some((bridge) => bridge.locale === 'en' && bridge.slug === 'taken-en')).toBe(false);
    // control: a free old path still gets both its bridge and its legacy TI mirror
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'previousSlug' && bridge.locale === 'en' && bridge.slug === 'free-en')).toBe(true);
    expect(plan.bridgePaths.some((bridge) => bridge.kind === 'legacyTiMirror' && bridge.locale === 'en' && bridge.slug === 'free-en')).toBe(true);
  });

  it('exposes plan-resolved multi-claimant winners and respects isActivePageOwner for active TI claims', () => {
    const winnerActive = {
      id: 'job-winner-active',
      slug: 'winner-it',
      canton: 'BE',
      slugByLocale: { it: 'winner-it', en: 'shared-en', de: 'winner-de', fr: 'winner-fr' },
      previousSlugsByLocale: { en: ['contested-old-en'] },
    } satisfies ActiveJobSlugMapRow;
    const losingDupActive = {
      id: 'job-losing-dup',
      slug: 'dup-it-legacy-slug',
      canton: 'BE',
      slugByLocale: { it: 'dup-it', en: 'shared-en', de: 'dup-de', fr: 'dup-fr' },
      previousSlugsByLocale: { en: ['contested-old-en'] },
    } satisfies ActiveJobSlugMapRow;
    const mirrorClaimant = {
      id: 'job-mirror-claimant',
      slug: 'mirror-it',
      canton: 'ZH',
      slugByLocale: { it: 'mirror-it', en: 'mirror-en', de: 'mirror-de', fr: 'mirror-fr' },
      previousSlugsByLocale: { en: ['dup-it-legacy-slug'] },
    } satisfies ActiveJobSlugMapRow;
    const plan = buildActiveJobBridgePathPlan([winnerActive, losingDupActive, mirrorClaimant], {
      winners: {},
      reservedHubSlugs: new Set(),
      // Only winnerActive actually emitted /en/find-jobs-bern/shared-en/
      isActivePageOwner: (locale, canton, slug, jobId) =>
        !(locale === 'en' && canton === 'BE' && slug === 'shared-en' && jobId === 'job-losing-dup'),
    });
    expect(plan.multiClaimantKeys).toBe(1);
    const winnerId = plan.multiClaimantWinnerByKey.get('BE::en::contested-old-en');
    expect(winnerId).toBeDefined();
    expect(plan.resolvedWinners['BE::en::contested-old-en']?.winnerJobIdentifier).toBe(winnerId);
    // losingDupActive did not own the active EN page, so its italian slug must not block mirrorClaimant's legacy TI mirror
    expect(plan.bridgePaths.some((bridge) =>
      bridge.kind === 'legacyTiMirror'
      && bridge.locale === 'en'
      && bridge.slug === 'dup-it-legacy-slug'
      && bridge.sourceJobIdentifier === 'job-mirror-claimant')).toBe(true);
  });

  it('marks a bridge removable only when jobCanonTarget resolves to its exact target', () => {
    const bridgePaths = [
      { path: '/old-section/old-slug/', locale: 'it', slug: 'old-slug', targetPath: '/new-section/current/', kind: 'previousSlug', canton: 'ZH' },
      { path: '/another-section/old-slug/', locale: 'it', slug: 'old-slug', targetPath: '/other-section/other/', kind: 'legacyTiMirror', canton: 'ZH' },
    ] as const;
    const entries = new Map<string, JobCanonEntryLike>([
      ['old-slug', { alias: { it: '/new-section/current' } }],
    ]);
    const classified = classifyBridgePaths(bridgePaths, entries);
    expect(classified.removable).toEqual(new Set(['/old-section/old-slug/']));
    expect(classified.keepBridge.get('/another-section/old-slug/')).toBe('targetMismatch');
  });

  it('keeps late fuzzy and implicit slugs until they exist in the final Worker map', () => {
    const serializedJob = {
      id: 'late-worker-map-fixture',
      slug: 'implicit-legacy-job-slug',
      canton: 'ZH',
      slugByLocale: {
        it: 'current-worker-map-slug',
        en: 'current-worker-map-slug',
        de: 'current-worker-map-slug',
        fr: 'current-worker-map-slug',
      },
    } satisfies ActiveJobSlugMapRow;
    const finalJob = {
      ...serializedJob,
      previousSlugs: ['implicit-legacy-job-slug', 'late-fuzzy-orphan-slug'],
      previousSlugsByLocale: {
        it: ['implicit-legacy-job-slug', 'late-fuzzy-orphan-slug'],
      },
    } satisfies ActiveJobSlugMapRow;
    const emittedBridges = buildActiveJobBridgePathPlan([finalJob], {
      winners: {},
      reservedHubSlugs: new Set(),
    }).bridgePaths;
    const targetBridges = emittedBridges.filter((bridge) =>
      bridge.locale === 'it'
      && ['implicit-legacy-job-slug', 'late-fuzzy-orphan-slug'].includes(bridge.slug),
    );
    expect(targetBridges.length).toBeGreaterThanOrEqual(2);

    const workerEntriesFromRows = (rows: readonly ActiveJobSlugMapRow[]) => {
      const entries = new Map<string, JobCanonEntryLike>();
      emitActiveJobCanonAliases(rows, {
        winners: {},
        reservedHubSlugs: new Set(),
        entryForSlug: () => undefined,
        workerWouldRecover: () => false,
        canWriteCrossLocalePath: () => true,
        emitAlias: (slug, locale, targetPath) => {
          const entry = entries.get(slug) ?? {};
          entry.alias = { ...(entry.alias ?? {}), [locale]: targetPath };
          entries.set(slug, entry);
        },
      });
      return entries;
    };

    // This is the file as localeJobsSplitPlugin originally serialized it:
    // it contains the legacy `job.slug`, but not the later previous-slug fact.
    const workerRows: ActiveJobSlugMapRow[] = [serializedJob];
    const staleInMemoryClassification = classifyBridgePaths(
      targetBridges,
      workerEntriesFromRows([finalJob]),
    );
    expect(staleInMemoryClassification.removable).toEqual(new Set(targetBridges.map((bridge) => bridge.path)));

    const preReconciliationClassification = classifyBridgePathsFromFinalWorkerMap(
      targetBridges,
      workerEntriesFromRows(workerRows),
      new Set(),
    );
    expect(preReconciliationClassification.removable.size).toBe(0);
    expect([...preReconciliationClassification.keepBridge.values()]).toEqual(
      Array.from({ length: targetBridges.length }, () => 'noEntry'),
    );

    const reconciliation = reconcileFinalWorkerSlugMapRows(workerRows, [finalJob]);
    expect(reconciliation.matchedJobIdentifiers).toEqual(new Set(['late-worker-map-fixture']));
    expect(reconciliation.unmatchedJobIdentifiers.size).toBe(0);
    expect(reconciliation.updatedJobCount).toBe(1);
    expect(workerRows[0].previousSlugsByLocale).toEqual({
      it: ['implicit-legacy-job-slug', 'late-fuzzy-orphan-slug'],
    });

    // Round-trip the updated JSON exactly as jobCanonRedirectMapPlugin does
    // when it reads dist/data/jobs-slug-map.json after jobsSeoPagesPlugin.
    const consumedWorkerRows = JSON.parse(JSON.stringify(workerRows)) as ActiveJobSlugMapRow[];
    const consumedShards = buildJobSlugShards(consumedWorkerRows as unknown as SlugMapJobEntry[]);
    expect(consumedShards[jobSlugShardKey('late-fuzzy-orphan-slug')]['late-fuzzy-orphan-slug']?._id)
      .toBe('late-worker-map-fixture');
    const exactMapClassification = classifyBridgePathsFromFinalWorkerMap(
      targetBridges,
      workerEntriesFromRows(consumedWorkerRows),
      reconciliation.matchedJobIdentifiers,
    );
    expect(exactMapClassification.removable).toEqual(new Set(targetBridges.map((bridge) => bridge.path)));
    expect(exactMapClassification.keepBridge.size).toBe(0);
  });

  it('does not reconcile aliases into a serialized row whose route identity drifted', () => {
    const serializedJob: ActiveJobSlugMapRow = {
      id: 'route-drift-fixture',
      slug: 'old-route-slug',
      canton: 'ZH',
      slugByLocale: { it: 'serialized-route' },
      previousSlugs: ['serialized-previous'],
    };
    const finalJob: ActiveJobSlugMapRow = {
      ...serializedJob,
      slugByLocale: { it: 'final-route' },
      previousSlugs: ['late-previous'],
    };

    const reconciliation = reconcileFinalWorkerSlugMapRows([serializedJob], [finalJob]);

    expect(reconciliation.matchedJobIdentifiers.size).toBe(0);
    expect(reconciliation.unmatchedJobIdentifiers).toEqual(new Set(['route-drift-fixture']));
    expect(reconciliation.updatedJobCount).toBe(0);
    expect(serializedJob.previousSlugs).toEqual(['serialized-previous']);
  });

  it('reconstructs registry prefixes and same-locale aliases for candidate paths', () => {
    const tracked = buildTrackedJobCanonEntries({
      'old-it': { it: '/cerca-lavoro-zurigo/old-it' },
      'legacy-en': { en: '/en/find-jobs-ticino/current-en' },
      'prefix-owner': { fr: '/fr/trouver-emploi-zurich/shared-route' },
      'prefix-owner-2': { fr: '/fr/trouver-emploi-berne/shared-route' },
    }, new Set(['old-it', 'legacy-en', 'current-en', 'shared-route']));

    expect(tracked.entries.get('old-it')?.it).toBe('/cerca-lavoro-zurigo');
    expect(tracked.entries.get('legacy-en')?.alias?.en).toBe('/en/find-jobs-ticino/current-en');
    expect(tracked.entries.get('current-en')?.en).toBe('/en/find-jobs-ticino');
    expect(tracked.entries.get('shared-route')?.fr).toBe('/fr/trouver-emploi-zurich');
  });

  it('classifies from the persisted streamed registry after a late compatibility overwrite', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-persisted-classification-'));
    const previousLocale = process.env.BUILD_LOCALE;
    try {
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
      fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), '[]');

      const persistedRegistry = {
        'compatibility-old-route': { en: '/en/find-jobs-zurich/worker-actual-destination' },
        'exact-old-route': { en: '/en/find-jobs-bern/worker-exact-destination' },
        'later-prefix-owner': { fr: '/fr/trouver-emploi-berne/shared-prefix-candidate' },
      };
      writeAllKnownJobSlugs(persistedRegistry, root);
      // The legacy part is read first, but the numbered shard is the later
      // owner of compatibility-old-route. Duplicate source keys inside the
      // legacy part retain file-order behavior for equal-order prefix paths.
      fs.writeFileSync(knownSlugsLegacyFile(root), `{
  "compatibility-old-route": { "en": "/en/find-jobs-ticino/legacy-compatibility-target" },
  "first-prefix-owner": { "fr": "/fr/trouver-emploi-zurich/shared-prefix-candidate" },
  "first-prefix-owner": { "fr": "/fr/trouver-emploi-geneve/shared-prefix-candidate" }
}`);

      process.env.BUILD_LOCALE = 'it';
      setJobCanonOrderingFields([]);
      const workerPlugin = jobCanonRedirectMapPlugin(root);
      await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);
      const workerShard = JSON.parse(fs.readFileSync(
        path.join(root, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey('compatibility-old-route')}.json`),
        'utf8',
      )) as Record<string, { alias?: Record<string, string> }>;
      expect(workerShard['compatibility-old-route']?.alias?.en)
        .toBe('/en/find-jobs-zurich/worker-actual-destination');
      const workerPrefixShard = JSON.parse(fs.readFileSync(
        path.join(root, 'dist', 'job-canon', 'v2', `${jobCanonV2ShardKey('shared-prefix-candidate')}.json`),
        'utf8',
      )) as Record<string, Record<string, string>>;
      expect(workerPrefixShard['shared-prefix-candidate']?.fr).toBe('/fr/trouver-emploi-zurich');

      // This models the GSC compatibility merge performed after the registry
      // write: the in-memory row now disagrees with the Worker input on disk.
      const tracking = readAllKnownJobSlugs(root) as Record<string, Record<string, string>>;
      tracking['compatibility-old-route'].en = '/en/find-jobs-ticino/legacy-compatibility-target';
      const bridgePaths = [
        {
          path: '/en/jobs-im-tessin/compatibility-old-route/',
          locale: 'en',
          slug: 'compatibility-old-route',
          targetPath: '/en/find-jobs-ticino/legacy-compatibility-target/',
          kind: 'previousSlug',
          canton: 'TI',
          sourceJobIdentifier: 'reconciled-active-job',
        },
        {
          path: '/en/jobs-im-tessin/exact-old-route/',
          locale: 'en',
          slug: 'exact-old-route',
          targetPath: '/en/find-jobs-bern/worker-exact-destination/',
          kind: 'previousSlug',
          canton: 'BE',
          sourceJobIdentifier: 'reconciled-active-job',
        },
      ] as const;
      const bridgeSlugs = new Set(bridgePaths.map(({ slug }) => slug));
      bridgeSlugs.add('shared-prefix-candidate');

      const inMemoryEntries = buildTrackedJobCanonEntries(tracking, bridgeSlugs).entries;
      expect(inMemoryEntries.get('shared-prefix-candidate')?.fr).toBe('/fr/trouver-emploi-geneve');
      const staleClassification = classifyBridgePaths(bridgePaths, inMemoryEntries);
      expect(staleClassification.removable).toContain('/en/jobs-im-tessin/compatibility-old-route/');

      const serializedWorkerJob: ActiveJobSlugMapRow = {
        id: 'reconciled-active-job',
        slug: 'reconciled-active-job',
        canton: 'ZH',
        slugByLocale: {
          it: 'reconciled-active-job',
          en: 'reconciled-active-job',
          de: 'reconciled-active-job',
          fr: 'reconciled-active-job',
        },
      };
      const finalWorkerJob: ActiveJobSlugMapRow = {
        ...serializedWorkerJob,
        previousSlugsByLocale: { en: ['compatibility-old-route', 'exact-old-route'] },
      };
      const reconciliation = reconcileFinalWorkerSlugMapRows([serializedWorkerJob], [finalWorkerJob]);
      expect(reconciliation.matchedJobIdentifiers).toEqual(new Set(['reconciled-active-job']));
      expect(reconciliation.unmatchedJobIdentifiers.size).toBe(0);
      expect(reconciliation.updatedJobCount).toBe(1);
      expect(serializedWorkerJob.previousSlugsByLocale)
        .toEqual({ en: ['compatibility-old-route', 'exact-old-route'] });

      const persistedEntries = buildTrackedJobCanonEntriesFromPersistedRegistry(root, bridgeSlugs).entries;
      expect(persistedEntries.get('shared-prefix-candidate')?.fr).toBe('/fr/trouver-emploi-zurich');
      const persistedClassification = classifyBridgePathsFromFinalWorkerMap(
        bridgePaths,
        persistedEntries,
        reconciliation.matchedJobIdentifiers,
      );
      expect(persistedClassification.removable).toEqual(new Set(['/en/jobs-im-tessin/exact-old-route/']));
      expect(persistedClassification.keepBridge.get('/en/jobs-im-tessin/compatibility-old-route/'))
        .toBe('targetMismatch');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (previousLocale === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = previousLocale;
    }
  });

  it('rejects a fixture whose maximum shard grows beyond five percent', () => {
    expect(assertMaxShardGrowthWithinPercent([100, 900], [100, 945], 5)).toBe(5);
    expect(() => assertMaxShardGrowthWithinPercent([100, 900], [100, 946], 5))
      .toThrow('maximum job-canon shard grew 5.11%, above 5%');
  });

  it('keeps ambiguous paths, exact-prefix paths, missing entries, and alias chains for PR-B', () => {
    const bridgePaths = [
      { path: '/it/ambiguous/', locale: 'it', slug: 'ambiguous', targetPath: '/it/one/', kind: 'previousSlug', canton: 'ZH' },
      { path: '/it/exact/', locale: 'it', slug: 'exact', targetPath: '/it/current/', kind: 'previousSlug', canton: 'ZH' },
      { path: '/it/missing/', locale: 'it', slug: 'missing', targetPath: '/it/current/', kind: 'previousSlug', canton: 'ZH' },
      { path: '/it/chain/', locale: 'it', slug: 'chain', targetPath: '/it/current/', kind: 'previousSlug', canton: 'ZH' },
      { path: '/it/next-bridge/', locale: 'it', slug: 'next-bridge', targetPath: '/it/current/', kind: 'crossLocale', canton: 'ZH' },
    ] as const;
    const entries = new Map<string, JobCanonEntryLike>([
      ['exact', { it: '/it/other-section' }],
      ['chain', { alias: { it: '/it/next-bridge' } }],
      ['next-bridge', { alias: { it: '/it/current' } }],
    ]);
    const classified = classifyBridgePaths(
      bridgePaths,
      entries,
      new Set(['it\u0000ambiguous']),
      new Set(['it\u0000exact']),
    );
    expect(classified.keepBridge.get('/it/ambiguous/')).toBe('ambiguousCanton');
    expect(classified.keepBridge.get('/it/exact/')).toBe('exactPrefix');
    expect(classified.keepBridge.get('/it/missing/')).toBe('noEntry');
    expect(classified.keepBridge.get('/it/chain/')).toBe('chain');
    expect(classified.removable.has('/it/next-bridge/')).toBe(true);
  });

  it('fails the build gate on a residual page, missing alias target, or missing keepBridge page', () => {
    const removableBridge = {
      path: '/cerca-lavoro-ticino/old-route/',
      locale: 'it',
      slug: 'old-route',
      targetPath: '/cerca-lavoro-zurigo/current-route/',
      kind: 'previousSlug',
      canton: 'ZH',
    } as const;
    const removableEntries = new Map<string, JobCanonEntryLike>([
      ['old-route', { alias: { it: removableBridge.targetPath.replace(/\/$/, '') } }],
    ]);
    const removableClassification = classifyBridgePaths([removableBridge], removableEntries);
    expect(removableClassification.removable.has(removableBridge.path)).toBe(true);
    expect(() => assertBridgePathDistCoverage(
      [{ indexPath: '/dist/cerca-lavoro-ticino/old-route/index.html', flatPath: '/dist/cerca-lavoro-ticino/old-route.html' }],
      [],
      () => true,
      () => true,
    )).toThrow('[job-alias-redirect-gate] removable path still has static HTML');
    expect(() => assertBridgePathClassificationCoverage(
      [removableBridge],
      { removable: new Set([removableBridge.path]), keepBridge: new Map() },
      new Map(),
    )).toThrow('[job-alias-redirect-gate] removable path has no exact Worker target');

    const keepBridge = { ...removableBridge, path: '/cerca-lavoro-ticino/unmapped-route/', slug: 'unmapped-route' };
    const keepClassification = classifyBridgePaths([keepBridge], new Map());
    expect(keepClassification.keepBridge.get(keepBridge.path)).toBe('noEntry');
    expect(() => assertBridgePathDistCoverage(
      [],
      [{ indexPath: '/dist/cerca-lavoro-ticino/unmapped-route/index.html', targetPath: 'https://frontaliereticino.ch/cerca-lavoro-zurigo/current-route/' }],
      () => false,
      () => false,
    )).toThrow('[job-alias-redirect-gate] path has neither an exact 301 nor a retained bridge');

    expect(() => assertBridgePathDistCoverage(
      [],
      [{ indexPath: '/dist/cerca-lavoro-ticino/unmapped-route/index.html', targetPath: 'https://frontaliereticino.ch/cerca-lavoro-zurigo/current-route/' }],
      () => true,
      () => false,
    )).toThrow('[job-alias-redirect-gate] retained bridge does not point to its planned canonical');
  });

  it('accepts retained HTML only when it is noindex and carries the exact target slug and canonical', () => {
    const targetPath = 'https://frontaliereticino.ch/cerca-lavoro-zurigo/current-route/';
    const indexPath = '/dist/cerca-lavoro-ticino/old-route/index.html';
    const html = [
      '<html><head>',
      '<meta name="robots" content="noindex,follow">',
      `<link rel="canonical" href="${targetPath}">`,
      '<script>window.__BRIDGE_TARGET_SLUG__="current-route";</script>',
      '</head><body>Retained bridge</body></html>',
    ].join('');

    expect(assertBridgePathDistCoverage(
      [],
      [{ indexPath, targetPath }],
      (candidatePath) => candidatePath === indexPath,
      (candidatePath, canonicalTarget) => candidatePath === indexPath
        && html.includes('<meta name="robots" content="noindex,follow">')
        && html.includes(`window.__BRIDGE_TARGET_SLUG__="${canonicalTarget.split('/').filter(Boolean).at(-1)}"`)
        && html.includes(`<link rel="canonical" href="${canonicalTarget}">`),
    )).toEqual({ removable404: 0, retained200: 1 });
  });

  it('measures four-locale bridge removal on a synthetic full-content corpus', () => {
    const locales = ['it', 'en', 'de', 'fr'] as const;
    const syntheticJobCount = 2048;
    const syntheticHtml = `<html><head></head><body>${'x'.repeat(32 * 1024)}</body></html>`;
    const htmlBytes = Buffer.byteLength(syntheticHtml, 'utf8');
    const jobs: ActiveJobSlugMapRow[] = Array.from({ length: syntheticJobCount }, (_, index) => {
      const suffix = String(index).padStart(4, '0');
      const currentSlug = `fixture-current-${suffix}`;
      const oldSlug = `fixture-previous-${suffix}`;
      return {
        id: `fixture-${suffix}`,
        slug: currentSlug,
        canton: 'TI',
        slugByLocale: Object.fromEntries(locales.map((locale) => [locale, currentSlug])),
        previousSlugsByLocale: Object.fromEntries(locales.map((locale) => [locale, [oldSlug]])),
      };
    });
    const heapStart = process.memoryUsage().heapUsed;
    let heapPeak = heapStart;
    const sampleHeap = (): void => {
      heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
    };
    const bridgePlan = buildActiveJobBridgePathPlan(jobs, {
      winners: {},
      reservedHubSlugs: new Set(),
      onHeapSample: sampleHeap,
    });
    const entries = new Map<string, JobCanonEntryLike>();
    const firstOldSlug = 'fixture-previous-0000';
    entries.set(firstOldSlug, {
      alias: Object.fromEntries(locales.map((locale) => [locale, `/wrong/${firstOldSlug}`])),
    });
    const activeAliasPlan = planActiveJobCanonAliases(
      bridgePlan,
      (slug) => entries.get(slug),
      sampleHeap,
    );
    for (const alias of activeAliasPlan.aliases) {
      const entry = { ...(entries.get(alias.slug) ?? {}) };
      const registryAlias = { ...(entry.alias ?? {}) };
      registryAlias[alias.locale] = alias.targetPath;
      entry.alias = registryAlias;
      entries.set(alias.slug, entry);
    }
    const classification = classifyBridgePaths(
      bridgePlan.bridgePaths,
      entries,
      activeAliasPlan.ambiguousCantonKeys,
      bridgePlan.activeRouteSlugKeys,
      sampleHeap,
    );
    sampleHeap();

    const metrics = Object.fromEntries(locales.map((locale) => {
      const paths = bridgePlan.bridgePaths.filter((bridge) => bridge.locale === locale);
      const removable = paths.filter((bridge) => classification.removable.has(bridge.path)).length;
      const retained = paths.filter((bridge) => classification.keepBridge.has(bridge.path)).length;
      return [locale, {
        bridgeCountBefore: paths.length,
        bridgeFullCountBefore: paths.length,
        removableBridgeCountBefore: removable,
        removableBridgeCountAfter: 0,
        bridgeCountAfter: retained,
        bridgeFullCountAfter: retained,
        htmlFilesRemoved: removable * 2,
        bytesRemoved: removable * 2 * htmlBytes,
      }];
    }));
    assertBridgePathClassificationCoverage(bridgePlan.bridgePaths, classification, entries);
    const removableOutputs = bridgePlan.bridgePaths
      .filter((bridge) => classification.removable.has(bridge.path))
      .map((bridge) => ({
        indexPath: `/dist/${bridge.path.replace(/^\/+|\/+$/g, '')}/index.html`,
        flatPath: `/dist/${bridge.path.replace(/^\/+|\/+$/g, '')}.html`,
      }));
    const retainedOutputs = bridgePlan.bridgePaths
      .filter((bridge) => classification.keepBridge.has(bridge.path))
      .map((bridge) => ({
        indexPath: `/dist/${bridge.path.replace(/^\/+|\/+$/g, '')}/index.html`,
        targetPath: bridge.targetPath,
      }));
    const retainedIndexes = new Set(retainedOutputs.map((output) => output.indexPath));
    const retainedTargets = new Map(retainedOutputs.map((output) => [output.indexPath, output.targetPath]));
    assertBridgePathDistCoverage(
      removableOutputs,
      retainedOutputs,
      (filePath) => retainedIndexes.has(filePath),
      (filePath, targetPath) => retainedTargets.get(filePath) === targetPath,
    );
    console.log(`[job-alias-fixture-measure] ${JSON.stringify({
      syntheticJobs: syntheticJobCount,
      htmlBytesPerPage: htmlBytes,
      byLocale: metrics,
      heapPeakMb: Number((heapPeak / (1024 * 1024)).toFixed(1)),
      heapOverStartMb: Number(((heapPeak - heapStart) / (1024 * 1024)).toFixed(1)),
    })}`);
    for (const locale of locales) {
      expect(metrics[locale]).toMatchObject({
        bridgeCountBefore: syntheticJobCount,
        bridgeFullCountBefore: syntheticJobCount,
        removableBridgeCountBefore: syntheticJobCount - 1,
        removableBridgeCountAfter: 0,
        bridgeCountAfter: 1,
        bridgeFullCountAfter: 1,
      });
    }
  });

  it('completes an isolated Worker invocation without a jobs SEO producer', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-no-producer-'));
    const previousLocale = process.env.BUILD_LOCALE;
    _resetJobsSeoPagesSignalForTests();
    process.env.BUILD_LOCALE = 'en';
    try {
      expect(shouldAwaitJobsSeoPagesFlushed()).toBe(false);
      const workerPlugin = jobCanonRedirectMapPlugin(root);
      await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (previousLocale === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = previousLocale;
      _resetJobsSeoPagesSignalForTests();
    }
  });

  it('waits for the registered jobs SEO producer before checking dist in a parallel-style closeBundle', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-jobs-seo-barrier-'));
    const previousLocale = process.env.BUILD_LOCALE;
    const previousFastBuild = process.env.FAST_BUILD;
    let workerRun: Promise<void> | undefined;
    _resetJobsSeoPagesSignalForTests();
    process.env.BUILD_LOCALE = 'it';
    delete process.env.FAST_BUILD;
    try {
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
      // Register the producer directly. This suite mocks jobsSeoPagesPlugin's
      // data helpers, so importing a second real plugin instance here would
      // make the test depend on Vitest's mocked module graph rather than the
      // shared build barrier contract.
      registerJobsSeoPagesProducer();
      expect(shouldAwaitJobsSeoPagesFlushed()).toBe(true);

      const workerPlugin = jobCanonRedirectMapPlugin(root);
      let workerFinished = false;
      workerRun = (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin)
        .then(() => { workerFinished = true; });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(workerFinished).toBe(false);
      expect(fs.existsSync(path.join(root, 'dist'))).toBe(false);

      const slug = 'parallel-handoff-worker-fixture';
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), '[]');
      writeAllKnownJobSlugs({
        [slug]: { it: `/cerca-lavoro-zurigo/${slug}` },
      }, root);
      setJobCanonOrderingFields([]);

      // Model the producer finishing its reconciled slug map while Worker
      // closeBundle is already running and still has no dist to inspect.
      resolveJobsSeoPagesFlushed();
      await workerRun;
      workerRun = undefined;

      const workerShardPath = path.join(
        root,
        'dist',
        'job-canon',
        'v2',
        `${jobCanonV2ShardKey(slug)}.json`,
      );
      expect(fs.existsSync(workerShardPath)).toBe(true);
      expect(JSON.parse(fs.readFileSync(workerShardPath, 'utf8'))[slug]?.it)
        .toBe('/cerca-lavoro-zurigo');
    } finally {
      resolveJobsSeoPagesFlushed();
      if (workerRun) await workerRun.catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
      if (previousLocale === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = previousLocale;
      if (previousFastBuild === undefined) delete process.env.FAST_BUILD;
      else process.env.FAST_BUILD = previousFastBuild;
      _resetJobsSeoPagesSignalForTests();
    }
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ] as const)('emits the Worker map for all-locale BUILD_LOCALE=%s', async (_label, buildLocale) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-all-locale-'));
    const previousLocale = process.env.BUILD_LOCALE;
    _resetJobsSeoPagesSignalForTests();
    if (buildLocale === undefined) delete process.env.BUILD_LOCALE;
    else process.env.BUILD_LOCALE = buildLocale;
    try {
      const slug = 'all-locale-worker-map-fixture';
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
      fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), '[]');
      writeAllKnownJobSlugs({
        [slug]: { en: `/en/find-jobs-zurich/${slug}` },
      }, root);
      setJobCanonOrderingFields([]);

      const workerPlugin = jobCanonRedirectMapPlugin(root);
      await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);

      const workerShardPath = path.join(
        root,
        'dist',
        'job-canon',
        'v2',
        `${jobCanonV2ShardKey(slug)}.json`,
      );
      expect(fs.existsSync(workerShardPath)).toBe(true);
      expect(JSON.parse(fs.readFileSync(workerShardPath, 'utf8'))[slug]?.en)
        .toBe('/en/find-jobs-zurich');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (previousLocale === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = previousLocale;
      _resetJobsSeoPagesSignalForTests();
    }
  });

  it.each(['en', 'de', 'fr'] as const)('does not emit a competing Worker map for BUILD_LOCALE=%s', async (buildLocale) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-non-owner-'));
    const previousLocale = process.env.BUILD_LOCALE;
    _resetJobsSeoPagesSignalForTests();
    process.env.BUILD_LOCALE = buildLocale;
    try {
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
      fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), '[]');
      writeAllKnownJobSlugs({}, root);
      setJobCanonOrderingFields([]);

      const workerPlugin = jobCanonRedirectMapPlugin(root);
      await (workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin);

      expect(fs.existsSync(path.join(root, 'dist', 'job-canon'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (previousLocale === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = previousLocale;
      _resetJobsSeoPagesSignalForTests();
    }
  });

  it.each([
    ['missing', undefined],
    ['invalid', '{}'],
    ['wrapped object', '{"jobs":[]}'],
    ['non-object row', '[[]]'],
  ] as const)('fails closed for an all-locale Worker slug map that is %s', async (state, mapContents) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-all-locale-invalid-'));
    const previousLocale = process.env.BUILD_LOCALE;
    _resetJobsSeoPagesSignalForTests();
    delete process.env.BUILD_LOCALE;
    try {
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), '[]');
      fs.mkdirSync(path.join(root, 'dist', 'data'), { recursive: true });
      if (mapContents !== undefined) {
        fs.writeFileSync(path.join(root, 'dist', 'data', 'jobs-slug-map.json'), mapContents);
      }
      writeAllKnownJobSlugs({}, root);
      setJobCanonOrderingFields([]);

      const workerPlugin = jobCanonRedirectMapPlugin(root);
      const expectedError = state === 'missing'
        ? 'all-locale build requires'
        : state === 'non-object row'
          ? 'must contain only object rows'
          : 'must contain an array';
      await expect((workerPlugin.closeBundle as () => Promise<void>).call(workerPlugin))
        .rejects.toThrow(expectedError);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (previousLocale === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = previousLocale;
      _resetJobsSeoPagesSignalForTests();
    }
  });
});

describe('historical job routes', () => {
  const vacancy = (id: string, slug: string, oldPath: string, extra: Record<string, unknown> = {}) => {
    const url = `https://example.test/jobs/${id}`;
    return {
      id, url, canton: 'AG', slug,
      historicalJobRoutes: [{ path: oldPath, locale: 'it', ownerId: id, sourcePostingUrlHref: url }],
      ...extra,
    };
  };
  const owner = vacancy('owner-claim', 'canton-sales-role', '/cerca-lavoro-giura/canton-sales-role/');
  const healthy = vacancy('healthy-owner', 'steady-office-role', '/cerca-lavoro-giura/steady-office-role/');
  const source = owner.historicalJobRoutes[0].path;
  const healthySource = healthy.historicalJobRoutes[0].path;
  const targetOf = ({ slug }: { slug: string }) => `/cerca-lavoro-argovia/${slug}/`;

  it.each([
    { reason: 'foreign_active_claim', canton: 'JU', expired: false },
    { reason: 'foreign_active_claim', canton: 'AG', expired: false },
    { reason: 'foreign_archived_claim', canton: 'JU', expired: true },
    { reason: 'foreign_archived_claim', canton: 'AG', expired: true },
  ])('leaves out a route with a foreign owner at either end, alone (%o)', ({ reason, canton, expired }) => {
    const rival = { id: 'foreign-owner', url: 'https://example.test/jobs/foreign', canton, slug: owner.slug };
    const { active, rejected } = planHistoricalJobRoutes({
      activeJobs: expired ? [owner, healthy] : [owner, rival, healthy],
      archivedJobs: expired ? [rival] : [],
    });
    expect(rejected).toEqual([{ ownerId: owner.id, source, reason }]);
    expect(active.map(({ source: from, target }) => [from, target])).toEqual([[healthySource, targetOf(healthy)]]);
  });

  const swapped = '/cerca-lavoro-argovia/canton-sales-role/';
  it.each([
    {
      reason: 'competing_historical_owner',
      activeJobs: [owner, vacancy('second-claimant', 'another-role', source)],
    },
    {
      // The company-hub namespace is never a vacancy address.
      reason: 'missing_current_canonical',
      activeJobs: [{ ...owner, slug: 'azienda-canton-sales' }],
    },
    {
      reason: 'ambiguous_active_owner',
      activeJobs: [owner, { ...owner }],
    },
    {
      // Two vacancies that swapped addresses: neither old one may redirect.
      reason: 'source_is_current_target',
      activeJobs: [owner, vacancy('current-tenant', owner.slug, swapped, { canton: 'JU' })],
      alsoLeft: [{ ownerId: 'current-tenant', source: swapped, reason: 'source_is_current_target' }],
    },
  ])('leaves out only the unproven route: $reason', ({ reason, activeJobs, alsoLeft = [] }) => {
    const { active, rejected } = planHistoricalJobRoutes({ activeJobs: [...activeJobs, healthy] });
    expect(rejected).toEqual([{ ownerId: owner.id, source, reason }, ...alsoLeft]);
    expect(active.map(({ source: from }) => from)).toEqual([healthySource]);
  });

  it('ignores a recorded route without a canonical address instead of planning it', () => {
    const broken = {
      ...owner,
      historicalJobRoutes: [
        { path: '/not-a-canton/canton-sales-role/', ownerId: owner.id, sourcePostingUrlHref: owner.url },
        ...owner.historicalJobRoutes,
      ],
    };
    const { active, rejected } = planHistoricalJobRoutes({ activeJobs: [broken] });
    expect(rejected).toEqual([]);
    expect(active.map(({ source: from }) => from)).toEqual([source]);
  });

  it('reports the routes left out in one line with count, reasons and examples', () => {
    const rejected = Array.from({ length: 12 }, (_, index) => ({
      ownerId: `owner-${index}`, source: `/cerca-lavoro-giura/role-${index}/`,
      reason: index ? 'foreign_active_claim' : 'target_not_active',
    }));
    const line = describeRejectedHistoricalRoutes(rejected);
    expect(line).toContain('left out=12 reasons={"target_not_active":1,"foreign_active_claim":11}');
    expect(line).toContain('owner-0 /cerca-lavoro-giura/role-0/ (target_not_active)');
    expect(line).toContain('(+2 more)');
    expect(line).not.toContain('\n');
  });

  it.each([
    { reason: 'target_not_active', pages: [targetOf(healthy)] },
    { reason: 'source_is_active_page', pages: [targetOf(healthy), targetOf(owner), source] },
  ])('leaves out only the route that the page inventory contradicts: $reason', ({ reason, pages }) => {
    const rows = [owner, healthy].map(({ url, ...row }) => ({ ...row, sourcePostingUrlHref: url }));
    const { active, rejected } = buildHistoricalJobCanonRoutes(rows, (pathname) => pages.includes(pathname));
    expect(rejected).toEqual([{ ownerId: owner.id, source, reason }]);
    expect(active.map(({ source: from }) => from)).toEqual([healthySource]);
  });

  type Release = { jobs?: Record<string, unknown>[]; pages?: string[] | null; proven?: string[]; overrides?: unknown; emitted?: string };
  const buildId = '1770000000001';
  /** Real slug-map projection and job-canon writer over a two-vacancy corpus. */
  const publishRelease = async ({ jobs = [owner, healthy], pages, proven, overrides, emitted }: Release) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-historical-exclusion-'));
    const dist = path.join(root, 'dist');
    const release = path.join(dist, 'job-canon');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('DEPLOY_BUILD_ID', buildId);
    vi.stubEnv('FAST_BUILD', '');
    vi.stubEnv('BUILD_LOCALE', 'it');
    _resetJobsSeoPagesSignalForTests();
    try {
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(jobs.map((job) => ({
        title: 'Collaboratore alle vendite', company: 'Azienda di prova', location: 'Spreitenbach', crawledAt: daysAgo(0), ...job,
      }))));
      if (overrides) fs.writeFileSync(path.join(root, 'data', 'job-canonical-overrides.json'), JSON.stringify(overrides));
      const split = localeJobsSplitPlugin(root);
      await (split.closeBundle as () => Promise<void>).call(split);
      if (emitted) {
        fs.mkdirSync(path.join(dist, emitted), { recursive: true });
        fs.writeFileSync(path.join(dist, emitted, 'index.html'), '<!doctype html>');
      }
      if (pages !== null) {
        const paths = pages ?? jobs.map((job) => targetOf(job as { slug: string }));
        fs.writeFileSync(path.join(dist, 'job-pages-manifest.json'), JSON.stringify(buildJobPagesManifest({ paths })));
        registerJobsSeoPagesProducer({ activePageManifest: true });
      }
      resolveJobsSeoPagesFlushed();
      setProvenHistoricalJobSources(proven ? new Set(proven) : null);
      const plugin = jobCanonRedirectMapPlugin(root);
      await (plugin.closeBundle as () => Promise<void>).call(plugin);
      // The gate the deploy runs on the release directory before any upload.
      execFileSync('bash', [
        '-c', 'source scripts/lib/deploy-it-pages-prep.sh && _validate_pages_job_canon_release "$1" "$2"',
        'validate', release, buildId,
      ], { encoding: 'utf8', stdio: 'pipe' });
      const manifest = JSON.parse(fs.readFileSync(path.join(release, 'manifest.json'), 'utf8'));
      const shards: Record<string, { exactRoutes?: Record<string, { target: string }> }> = Object.assign({},
        ...fs.readdirSync(path.join(release, 'v2')).map((file) => JSON.parse(fs.readFileSync(path.join(release, 'v2', file), 'utf8'))));
      const routes = Object.fromEntries(Object.values(shards)
        .flatMap(({ exactRoutes }) => Object.entries(exactRoutes ?? {}).map(([from, { target }]) => [from, target])));
      const warnings = log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('historical job routes left out'));
      return { manifest, routes, shards, warnings };
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
      _resetJobsSeoPagesSignalForTests();
      clearJobCanonOrderingFields();
      setProvenHistoricalJobSources(null);
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  const inventoryFor = (...sources: string[]) => ({
    buildId, files: [...new Set(sources.map((from) => `${jobCanonV2ShardKey(from.split('/').at(-2)!)}.json`))].sort(),
  });

  it('publishes every proven route without a warning', async () => {
    const { manifest, routes, warnings } = await publishRelease({ proven: [source, healthySource] });
    expect(routes).toEqual({ [source]: targetOf(owner), [healthySource]: targetOf(healthy) });
    expect(manifest.exactRoutes).toEqual(inventoryFor(source, healthySource));
    expect(warnings).toEqual([]);
  });

  // An address already covered by an exact vacancy recovery lies in the current canton.
  const recovered = vacancy(owner.id, owner.slug, '/cerca-lavoro-argovia/earlier-sales-role/', {
    previousSlugsByLocale: { it: ['earlier-sales-role'] },
  });
  const credentials = 'https://reader@example.test/jobs/owner-claim';
  it.each<Release & { reason: string; left?: string }>([
    { reason: 'not_proven_by_page_build', proven: [healthySource] },
    { reason: 'source_already_emitted', emitted: source },
    { reason: 'target_not_active', pages: [targetOf(healthy)] },
    { reason: 'source_is_active_page', pages: [targetOf(healthy), targetOf(owner), source] },
    {
      reason: 'foreign_active_claim',
      jobs: [owner, healthy, { id: 'foreign-owner', url: 'https://example.test/jobs/foreign', canton: 'JU', slug: owner.slug }],
      pages: [targetOf(healthy), targetOf(owner)],
    },
    {
      reason: 'exact_vacancy_claim',
      jobs: [recovered, healthy],
      left: '/cerca-lavoro-argovia/earlier-sales-role/',
      overrides: {
        overrides: {},
        exactVacancyRedirects: [{
          source: '/cerca-lavoro-argovia/earlier-sales-role/', destination: targetOf(owner), ownerId: owner.id, ownerUrl: owner.url,
        }],
      },
    },
    {
      // The Worker refuses a posting URL that carries credentials.
      reason: 'invalid_claim',
      jobs: [{ ...owner, url: credentials, historicalJobRoutes: [{ ...owner.historicalJobRoutes[0], sourcePostingUrlHref: credentials }] }, healthy],
    },
  ])('finishes the map without the one route it cannot publish: $reason', async ({ reason, left = source, ...input }) => {
    const { manifest, routes, warnings } = await publishRelease(input);
    expect(routes).toEqual({ [healthySource]: targetOf(healthy) });
    expect(manifest.exactRoutes).toEqual(inventoryFor(healthySource));
    expect(warnings).toEqual([
      `::warning::[job-canon-redirect-map] historical job routes left out=1 reasons={"${reason}":1}: ${owner.id} ${left} (${reason})`,
    ]);
  });

  it('declares no historical inventory when the active-page manifest is missing', async () => {
    const { manifest, routes, warnings } = await publishRelease({ pages: null });
    expect(routes).toEqual({});
    expect(manifest).not.toHaveProperty('exactRoutes');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('left out=2 reasons={"target_not_active":2}');
  });

  it('publishes the 28 attested variants for four Limmattal postings in declared v2 shards', async () => {
    const seeds = loadHistoricalJobRouteSeeds(process.cwd());
    expect(seeds.size).toBe(4);
    expect([...seeds.values()].map(routes => routes.length)).toEqual([7, 7, 7, 7]);
    const policy = JSON.parse(fs.readFileSync('data/job-canton-relocations.json', 'utf8'));
    const activeJobs = policy.map(move => ({
      id: move.ownerId, url: move.sourcePostingUrl, canton: move.toCanton,
      title: 'Collaboratore alle vendite', company: 'JYSK', location: 'Spreitenbach', crawledAt: daysAgo(0),
      ...move.historicalSlugs,
    }));
    const { active: routes, rejected } = planHistoricalJobRoutes({ activeJobs, seedsByOwner: seeds });
    expect(rejected).toEqual([]);
    expect(routes).toHaveLength(28);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-canon-historical-release-'));
    const dist = path.join(root, 'dist');
    vi.stubEnv('DEPLOY_BUILD_ID', buildId);
    vi.stubEnv('FAST_BUILD', '');
    vi.stubEnv('BUILD_LOCALE', 'it');
    _resetJobsSeoPagesSignalForTests();
    try {
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      fs.copyFileSync('data/job-historical-routes.json', path.join(root, 'data', 'job-historical-routes.json'));
      fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(activeJobs));
      const split = localeJobsSplitPlugin(root);
      await (split.closeBundle as () => Promise<void>).call(split);
      const pages = activeJobs.flatMap(job => Object.entries(job.slugByLocale).map(([locale, slug]) =>
        buildCanonicalJobDetailPath(locale as 'it' | 'en' | 'de' | 'fr', job, String(slug), 'AG'),
      ));
      fs.writeFileSync(path.join(dist, 'job-pages-manifest.json'), JSON.stringify(buildJobPagesManifest({ paths: pages })));
      registerJobsSeoPagesProducer({ activePageManifest: true });
      resolveJobsSeoPagesFlushed();
      const plugin = jobCanonRedirectMapPlugin(root);
      await (plugin.closeBundle as () => Promise<void>).call(plugin);
      const release = path.join(dist, 'job-canon');
      const manifest = JSON.parse(fs.readFileSync(path.join(release, 'manifest.json'), 'utf8'));
      const files = new Set();
      for (const { source, locale, target, ownerId, sourcePostingUrlHref } of routes) {
        const job = activeJobs.find(({ id }) => id === ownerId);
        expect(job.url).toBe(sourcePostingUrlHref);
        expect(target).toBe(buildCanonicalJobDetailPath(locale, job, job.slugByLocale[locale], 'AG'));
        const slug = source.split('/').at(-2)!;
        const filename = jobCanonV2ShardKey(slug) + '.json';
        files.add(filename);
        const bytes = fs.readFileSync(path.join(release, 'v2', filename));
        expect(manifest.v2.files[filename].sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
        expect(JSON.parse(bytes.toString())[slug].exactRoutes[source]).toEqual({ target, locale, ownerId, sourcePostingUrlHref, buildId });
      }
      expect(manifest.exactRoutes).toEqual({ buildId, files: [...files].sort() });
    } finally {
      vi.unstubAllEnvs();
      _resetJobsSeoPagesSignalForTests();
      clearJobCanonOrderingFields();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
