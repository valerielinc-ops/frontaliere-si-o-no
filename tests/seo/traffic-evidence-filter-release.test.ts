// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GSC_DEMAND_MIN_IMPRESSED_PATHS,
  GSC_DEMAND_WINDOW_DAYS,
  getTrafficEvidenceFilter,
  releaseTrafficEvidenceFilter,
  _resetForTests,
} from '../../build-plugins/shared/trafficEvidenceFilter';
import { lowYieldSitemapDecision, lowYieldSitemapEvidenceFrom } from '../../build-plugins/shared/lowYieldSitemapPolicy';

let roots: string[] = [];

afterEach(() => {
  _resetForTests();
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  roots = [];
});

function writeEvidence(root: string, pages: Record<string, number>): void {
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'evidence-index.json'),
    JSON.stringify({ ga4: { pages } }),
  );
}

describe('traffic evidence filter release', () => {
  it('clears held indexes and reloads updated evidence on the next reader', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-evidence-release-'));
    roots.push(root);
    writeEvidence(root, { '/old-path/': 3 });

    const firstReader = getTrafficEvidenceFilter(root);
    expect(firstReader.hasTraffic('/old-path/')).toBe(true);
    expect(firstReader.memoryStats().trafficSet).toBe(1);

    writeEvidence(root, { '/new-path/': 4 });
    expect(getTrafficEvidenceFilter(root)).toBe(firstReader);
    expect(firstReader.hasTraffic('/new-path/')).toBe(false);

    expect(releaseTrafficEvidenceFilter(root)).toBe(true);
    expect(firstReader.memoryStats()).toEqual({ trafficSet: 0, firstSeen: 0 });
    expect(firstReader.hasTraffic('/old-path/')).toBe(false);

    const reloadedReader = getTrafficEvidenceFilter(root);
    expect(reloadedReader).not.toBe(firstReader);
    expect(reloadedReader.hasTraffic('/new-path/')).toBe(true);
    expect(reloadedReader.hasTraffic('/old-path/')).toBe(false);
  });

  it('does not release evidence owned by another root and is idempotent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-evidence-release-'));
    const otherRoot = path.resolve(root, 'other');
    roots.push(root);
    fs.mkdirSync(otherRoot);
    writeEvidence(root, { '/owned-here/': 1 });
    writeEvidence(otherRoot, { '/owned-there/': 1 });
    const filter = getTrafficEvidenceFilter(root);

    expect(releaseTrafficEvidenceFilter(otherRoot)).toBe(false);
    expect(filter.hasTraffic('/owned-here/')).toBe(true);
    expect(releaseTrafficEvidenceFilter(root)).toBe(true);
    expect(releaseTrafficEvidenceFilter(root)).toBe(false);
  });

  it('releases only behind the post-walk sequential barrier, after every parallel reader', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../..', rel), 'utf8');
    const readers = [
      'build-plugins/jobsSeoPagesPlugin.ts',
      'build-plugins/eventsSeoPagesPlugin.ts',
      'build-plugins/orphanQueryLandingPlugin.ts',
      'build-plugins/plateAuctionsPagesPlugin.ts',
      'build-plugins/professionCityLandings.ts',
      'build-plugins/relatedSearchClustersPlugin.ts',
      // F8 low-yield sitemap readers: both read the singleton inside a plain
      // closeBundle, which has to finish before the post-walk release.
      'build-plugins/salaryHubPlugin.ts',
      'build-plugins/fuelDailyPagesPlugin.ts',
      // F8b: profession-cantons reads it from emitProfessionCantonPages, called
      // by its plain closeBundle (the plugin is `enforce: 'post'`, which orders
      // the plugin, not the hook, so it still finishes before the barrier).
      'build-plugins/professionCantonLandings.ts',
      // Canton «public administration» pages: isPublished() before the first await.
      'build-plugins/publicAdminCantonPages.ts',
    ];
    // Readers run as plain (parallel) closeBundle hooks: none may release the
    // singleton itself, or a sibling still reading it would see emptied data.
    for (const reader of readers) {
      const source = read(reader);
      expect(source, reader).toContain('getTrafficEvidenceFilter(');
      expect(source, reader).not.toContain('releaseTrafficEvidenceFilter');
    }

    const postWalk = read('build-plugins/postWalkCoordinatorPlugin.ts');
    const hook = postWalk.slice(postWalk.indexOf('closeBundle: {'));
    expect(hook).toMatch(/^closeBundle: \{\s*order: 'post',\s*sequential: true,\s*handler: async \(\) => \{/u);
    expect(postWalk.match(/releaseTrafficEvidenceFilter\(rootDir\);/gu)).toHaveLength(1);
    expect(hook.indexOf('releaseTrafficEvidenceFilter(rootDir);'))
      .toBeLessThan(hook.indexOf('const distDir'));

    const config = read('vite.config.ts');
    const barrier = config.indexOf('postWalkCoordinatorPlugin(__dirname');
    expect(barrier).toBeGreaterThan(0);
    for (const name of [
      'jobsSeoPagesPlugin',
      'eventsSeoPagesPlugin',
      'plateAuctionsPagesPlugin',
      'relatedSearchClustersPlugin',
      'salaryHubPlugin',
      'fuelDailyPagesPlugin',
      'professionCantonLandings',
      'publicAdminCantonPages',
    ]) {
      const at = config.indexOf(`${name}(__dirname`);
      expect(at, name).toBeGreaterThan(0);
      expect(at, name).toBeLessThan(barrier);
    }

    // The F8 readers are plain parallel closeBundle hooks: neither `order: 'post'`
    // nor `sequential: true` (either would let the hook run behind the barrier).
    for (const reader of [
      'build-plugins/salaryHubPlugin.ts',
      'build-plugins/fuelDailyPagesPlugin.ts',
      'build-plugins/professionCantonLandings.ts',
    ]) {
      const source = read(reader);
      expect(source, reader).not.toMatch(/sequential:\s*true/u);
      expect(source, reader).not.toMatch(/order:\s*'post'/u);
      expect(source, reader).toMatch(/async closeBundle\(\) \{/u);
    }

    const allReaders = fs.readdirSync(path.resolve(import.meta.dirname, '../../build-plugins'))
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => read(`build-plugins/${file}`).includes('getTrafficEvidenceFilter('))
      .map((file) => `build-plugins/${file}`)
      .sort();
    expect(allReaders).toEqual([...readers].sort());
  });

  it('the low-yield rule reads the demand gate live: active before the release, dormant (keeps all) after it', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-evidence-release-'));
    roots.push(root);
    const pages: Record<string, number> = {};
    for (let i = 0; i < GSC_DEMAND_MIN_IMPRESSED_PATHS; i += 1) pages[`/pagina-${i}/`] = 1;
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'data', 'evidence-index.json'),
      JSON.stringify({ windowDays: GSC_DEMAND_WINDOW_DAYS, gsc: { pages } }),
    );

    // What salaryHubPlugin / fuelDailyPagesPlugin do in closeBundle.
    const filter = getTrafficEvidenceFilter(root);
    const evidence = lowYieldSitemapEvidenceFrom(filter, Date.parse('2026-12-05T00:00:00Z'));
    expect(evidence.demand.active).toBe(true);
    expect(lowYieldSitemapDecision(['/pagina-1/'], evidence)).toEqual({ keep: true, reason: 'impressions' });

    // The post-walk barrier: a reader that runs AFTER it sees no demand, so the
    // rule would keep every URL as dormant evidence and the build removes nothing.
    expect(releaseTrafficEvidenceFilter(root)).toBe(true);
    expect(evidence.demand.active).toBe(false);
    expect(lowYieldSitemapDecision(['/altra/'], evidence)).toEqual({ keep: true, reason: 'dormant-evidence' });
  });
});
