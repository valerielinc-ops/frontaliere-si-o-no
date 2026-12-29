// @vitest-environment node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';
import { buildOrphanQueryAliases } from '../scripts/lib/orphan-query-aliases.mjs';

const ROOT = path.resolve(__dirname, '..');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

type Query = { query: string; clicks: number; impressions: number };
const query = (text: string, impressions: number): Query => ({ query: text, clicks: 0, impressions });

/** The real script in its own small repository: input, slug store and output are all ours. */
function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orphan-canonical-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'data'));
  fs.copyFileSync(path.join(ROOT, 'scripts/cluster-orphan-queries.mjs'), path.join(root, 'scripts/cluster-orphan-queries.mjs'));
  fs.symlinkSync(path.join(ROOT, 'scripts/lib'), path.join(root, 'scripts/lib'));
  writeAllKnownJobSlugs({}, root);
  const env = { ...process.env };
  delete env.GSC_ORPHAN_CLUSTERS_OUT;
  return (queries: Query[]) => {
    fs.writeFileSync(path.join(root, 'data/gsc-orphan-queries.json'), JSON.stringify({ orphan: queries }));
    execFileSync('node', ['scripts/cluster-orphan-queries.mjs'], { cwd: root, stdio: 'pipe', env });
    return JSON.parse(fs.readFileSync(path.join(root, 'data/gsc-orphan-queries-clusters.json'), 'utf8')).clusters;
  };
}

describe('cluster-orphan-queries keeps a published address', () => {
  it('when another word order overtakes it, and when it drops out of the snapshot', () => {
    const run = makeRepo();
    const slugs = (clusters: Array<{ canonicalSlug: string }>) => clusters.map((cluster) => cluster.canonicalSlug);
    expect(slugs(run([query('emploi logisticien valais', 6), query('logisticien emploi valais', 5)]))).toEqual(['emploi-logisticien-valais']);

    const [overtaken] = run([query('emploi logisticien valais', 5), query('logisticien emploi valais', 9)]);
    expect(overtaken).toMatchObject({
      clusterId: 'fr-emploi-logisticien-valais', canonicalSlug: 'emploi-logisticien-valais',
      canonicalQuery: 'emploi logisticien valais', totalImpressions: 14,
    });
    expect(buildOrphanQueryAliases([overtaken])).toMatchObject({
      '/fr/recherche/logisticien-emploi-valais/': '/fr/recherche/emploi-logisticien-valais/',
    });

    expect(slugs(run([query('logisticien emploi valais', 9)]))).toEqual(['emploi-logisticien-valais']);
  });

  it('while a new cluster still takes its most-seen query', () => {
    const run = makeRepo();
    run([query('emploi logisticien valais', 6)]);
    const clusters = run([query('emploi logisticien valais', 6), query('opticien suisse emploi', 5), query('emploi opticien suisse', 8)]);
    expect(clusters.map((cluster: { canonicalSlug: string }) => cluster.canonicalSlug).sort())
      .toEqual(['emploi-logisticien-valais', 'emploi-opticien-suisse']);
  });
});
