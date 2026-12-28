import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { prepareLandscapeOgInventory } from '../build-plugins/jobOgImagesPlugin';
import { JOB_OG_LANDSCAPE_IMAGE_VERSION } from '../build-plugins/shared/jobOgImageVersion.mjs';
import { certifyLandscapeCoverage, inspectLandscapeCoverage } from '../build-plugins/shared/jobOgLandscapeProof';
import {
  assertPinnedSource,
  assertSourceManifest,
  partitionMissingDescriptors,
} from '../scripts/ci/job-og-landscape-proof';

const name = (slug: string) => `${slug}.${JOB_OG_LANDSCAPE_IMAGE_VERSION}.webp`;
const archive = name('archive-landing-card');
const job = name('test-job');
const inventory = { jobs: [job], archive };
const makeWebp = (width = 1200, height = 630) => sharp({
  create: { width, height, channels: 3, background: '#21436b' },
}).webp().toBuffer();

async function withScratch(test: (directory: string) => Promise<void> | void) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'job-og-landscape-proof-'));
  try {
    await test(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

describe('landscape OG coverage', () => {
  it('hands off opaque descriptor keys and pins every shard to one immutable source snapshot', () => {
    const snapshotSha256 = 'a'.repeat(64);
    const sourceRunId = '52280012345';
    const archiveDescriptor = name('archive-landing-card');
    const jobA = name('job-a');
    const jobB = name('job-b');
    const jobC = name('job-c');
    const descriptors = [jobA, jobB, jobC, archiveDescriptor];
    const key = (descriptor: string) => createHash('sha256').update(descriptor).digest('hex');
    const shards = partitionMissingDescriptors(descriptors, archiveDescriptor, sourceRunId, snapshotSha256);

    expect(shards.map(({ descriptors: shardDescriptors }) => shardDescriptors)).toEqual([
      [key(jobA), key(archiveDescriptor)],
      [key(jobB)],
      [key(jobC)],
      [],
    ]);
    expect(shards.every((shard) => shard.sourceRunId === sourceRunId
      && shard.snapshotSha256 === snapshotSha256 && !('jobs' in shard))).toBe(true);
    expect(JSON.stringify(shards)).not.toMatch(/job-a|job-b|job-c|title|company|salary|sourceLang/u);
    expect(() => assertPinnedSource(shards[0], sourceRunId, snapshotSha256)).not.toThrow();
    expect(() => assertPinnedSource(shards[0], '52280012346', snapshotSha256)).toThrow('source run');
    expect(() => assertPinnedSource(shards[0], sourceRunId, 'b'.repeat(64))).toThrow('snapshot');
    expect(() => assertPinnedSource({ ...shards[0], jobs: [{ title: 'raw row' }] } as never, sourceRunId, snapshotSha256))
      .toThrow('descriptor-only');
    expect(() => partitionMissingDescriptors([name('job-a'), name('job-a')], archiveDescriptor, sourceRunId, snapshotSha256))
      .toThrow('invalid or duplicate');
    expect(() => assertSourceManifest({ sourceRunId, snapshotSha256 }, sourceRunId, snapshotSha256)).not.toThrow();
    expect(() => assertSourceManifest({ sourceRunId, snapshotSha256, inventory: descriptors } as never, sourceRunId, snapshotSha256))
      .toThrow('only immutable artifact identity');
  });

  it('requires a full proof including the archive card, even with good cached WebPs', () => withScratch(async (dir) => {
    const webp = await makeWebp();
    fs.writeFileSync(path.join(dir, job), webp);
    fs.writeFileSync(path.join(dir, '.complete'), '{"webp_files":1}');
    expect(inspectLandscapeCoverage(dir, inventory).missing).toEqual([job, archive]);
    await expect(certifyLandscapeCoverage(dir, inventory)).rejects.toThrow(archive);
    expect(inspectLandscapeCoverage(dir, inventory).missing).toHaveLength(2);
    fs.writeFileSync(path.join(dir, archive), webp);
    expect(await certifyLandscapeCoverage(dir, inventory)).toEqual({ entries: 2, decoded: 2 });
    expect(inspectLandscapeCoverage(dir, inventory)).toMatchObject({ missing: [], bytesRead: 2 * webp.length });
    expect(await certifyLandscapeCoverage(dir, inventory)).toEqual({ entries: 2, decoded: 0 });
  }));

  it('rejects wrong versions, sizes, incomplete bytes and incorrect dimensions', () => withScratch(async (dir) => {
    const webp = await makeWebp();
    const proof = path.join(dir, '.landscape-coverage.json');
    fs.writeFileSync(path.join(dir, job), webp);
    fs.writeFileSync(path.join(dir, archive), webp);
    await certifyLandscapeCoverage(dir, inventory);
    const original = fs.readFileSync(proof, 'utf8');
    fs.writeFileSync(proof, JSON.stringify({ ...JSON.parse(original), version: 'old-renderer' }));
    expect(inspectLandscapeCoverage(dir, inventory).missing).toHaveLength(2);
    fs.writeFileSync(proof, original);
    fs.writeFileSync(path.join(dir, job), webp.subarray(0, -1));
    expect(inspectLandscapeCoverage(dir, inventory).missing).toEqual([job]);
    fs.writeFileSync(path.join(dir, job), await makeWebp(1080, 1350));
    await expect(certifyLandscapeCoverage(dir, inventory)).rejects.toThrow(job);
  }));

  it('reuses identical deduplicated descriptors across snapshots and plans only changed pixels', () => withScratch(async (dir) => {
    const row = { id: 'job-1', slug: 'candidato-ticino', title: 'Addetto alla vendita',
      titleByLocale: { it: 'Addetto alla vendita' }, sourceLang: 'it', company: 'Esempio SA' };
    const first = prepareLandscapeOgInventory(process.cwd(), [row, row], dir);
    expect(first.inventory.jobs).toHaveLength(1);
    const webp = await makeWebp();
    for (const filename of [...first.inventory.jobs, first.inventory.archive]) fs.writeFileSync(path.join(first.directory, filename), webp);
    await certifyLandscapeCoverage(first.directory, first.inventory);
    const equivalent = prepareLandscapeOgInventory(process.cwd(), [{ ...row, postedDate: '2026-12-01' }], dir);
    expect(equivalent.inventory).toEqual(first.inventory);
    expect(inspectLandscapeCoverage(equivalent.directory, equivalent.inventory).missing).toEqual([]);
    const changedRow = { ...row, title: 'Responsabile della vendita', titleByLocale: { it: 'Responsabile della vendita' } };
    const changed = prepareLandscapeOgInventory(process.cwd(), [changedRow], dir);
    expect(inspectLandscapeCoverage(changed.directory, changed.inventory).missing).toEqual(changed.inventory.jobs);
    expect(() => prepareLandscapeOgInventory(process.cwd(), [row, changedRow], dir)).toThrow('Ambiguous landscape OG');
    expect(() => prepareLandscapeOgInventory(process.cwd(), [{ ...row, slug: 'nested/job' }], dir))
      .toThrow('noncanonical job slug');
  }));

  it('keeps landscape generation off by default and separates artifact proof from scheduled portrait prewarm', () => {
    const renderer = fs.readFileSync(path.resolve('build-plugins/jobOgImagesPlugin.ts'), 'utf8');
    const pages = fs.readFileSync(path.resolve('build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    const production = fs.readFileSync(path.resolve('.github/workflows/deploy.yml'), 'utf8');
    const proof = fs.readFileSync(path.resolve('.github/workflows/job-og-landscape-proof.yml'), 'utf8');
    const urlHelpers = fs.readFileSync(path.resolve('build-plugins/shared/jobOgImageVersion.mjs'), 'utf8');
    expect(renderer).toContain("process.env.JOB_OG_LANDSCAPE_ENABLED === '1'");
    expect(pages).not.toContain('jobs-landscape');
    expect(pages).toContain('activeJobOgImageMetadata(');
    expect(urlHelpers).toContain('versionedJobOgImageUrl(');
    expect(urlHelpers).toContain('versionedJobOgLandscapeImageUrl(');
    expect(production).not.toMatch(/job-og-cache-r2\.mjs (save|restore) landscape/u);
    expect(proof).toContain('actions: read');
    expect(proof).toContain('jobs-master-${{ inputs.source_run_id }}');
    expect(proof.match(/name: jobs-master-\$\{\{ inputs\.source_run_id \}\}/gu)).toHaveLength(3);
    expect(proof).toContain('SOURCE_RUN_ID: ${{ inputs.source_run_id }}');
    expect(proof).toContain('retention-days: 2');
    expect(proof).not.toMatch(/workflow_run:|R2_|actions\/cache\/save/u);
  });
});
