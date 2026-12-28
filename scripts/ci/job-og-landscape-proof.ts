import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { iterateJsonArrayFile } from '../lib/read-large-json.mjs';
import { selectNormalizedActiveJobDetailRows } from '../../build-plugins/shared/activeJobDetailInventory.mjs';
import { prepareLandscapeOgInventory, renderJobOgImages, type JobMinimal } from '../../build-plugins/jobOgImagesPlugin';
import { certifyLandscapeCoverage, inspectLandscapeCoverage, LANDSCAPE_COVERAGE_RECEIPT } from '../../build-plugins/shared/jobOgLandscapeProof';

const SHARDS = 4;
export type LandscapeShardPlan = {
  sourceRunId: string;
  snapshotSha256: string;
  includeArchive: boolean;
  descriptors: string[];
};
export type LandscapeSourceManifest = { sourceRunId: string; snapshotSha256: string };
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const write = (file: string, value: unknown) => writeFileSync(file, `${JSON.stringify(value)}\n`);
const descriptorKey = (name: string) => createHash('sha256').update(name).digest('hex');

function landscapeProofJobs(snapshot: string): Iterable<JobMinimal> {
  const rows = iterateJsonArrayFile(snapshot);
  if (process.env.JOB_OG_LANDSCAPE_SAME_RUN === '1') {
    return selectNormalizedActiveJobDetailRows(rows).jobs as Iterable<JobMinimal>;
  }
  return rows as Iterable<JobMinimal>;
}

export function landscapeAdmissionManifest(
  source: LandscapeSourceManifest,
  sourceRunAttempt: string,
  sourceSha: string,
  prepared: ReturnType<typeof prepareLandscapeOgInventory>,
  coverageReceiptSha256: string,
) {
  validatePinnedSource(source.sourceRunId, source.snapshotSha256);
  if (!/^[1-9]\d{0,8}$/u.test(sourceRunAttempt) || !/^[a-f0-9]{40}$/u.test(sourceSha)
      || !/^[a-f0-9]{64}$/u.test(coverageReceiptSha256)) {
    throw new Error('Invalid same-run landscape admission provenance');
  }
  return {
    ...source,
    sourceRunAttempt,
    sourceSha,
    jobsDescriptorKeys: prepared.inventory.jobs,
    archiveDescriptorKey: prepared.inventory.archive,
    slugToCacheName: Object.fromEntries(prepared.files),
    coverageReceiptSha256,
  };
}

async function sha256File(filename: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

function validatePinnedSource(sourceRunId: string, snapshotSha256: string): void {
  if (!/^[1-9]\d{0,19}$/u.test(sourceRunId)) throw new Error('Landscape source run ID is invalid');
  if (!/^[a-f0-9]{64}$/u.test(snapshotSha256)) throw new Error('Landscape source snapshot SHA-256 is invalid');
}

export function partitionMissingDescriptors(
  missing: string[], archive: string, sourceRunId: string, snapshotSha256: string,
): LandscapeShardPlan[] {
  validatePinnedSource(sourceRunId, snapshotSha256);
  const descriptorPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*\.webp$/u;
  if (!descriptorPattern.test(archive) || new Set(missing).size !== missing.length
    || missing.some((name) => !descriptorPattern.test(name))) {
    throw new Error('Landscape plan contains invalid or duplicate descriptors');
  }
  const shards: LandscapeShardPlan[] = Array.from({ length: SHARDS }, () => ({
    sourceRunId,
    snapshotSha256,
    includeArchive: false,
    descriptors: [],
  }));
  let index = 0;
  for (const descriptor of missing.filter((name) => name !== archive)) {
    shards[index % SHARDS].descriptors.push(descriptorKey(descriptor));
    index += 1;
  }
  if (missing.includes(archive)) {
    shards[0].includeArchive = true;
    shards[0].descriptors.push(descriptorKey(archive));
  }
  return shards;
}

export function assertSourceManifest(
  manifest: LandscapeSourceManifest, sourceRunId: string, snapshotSha256: string,
): void {
  validatePinnedSource(sourceRunId, snapshotSha256);
  if (JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify(['snapshotSha256', 'sourceRunId'])) {
    throw new Error('Landscape source manifest must contain only immutable artifact identity');
  }
  if (manifest.sourceRunId !== sourceRunId) throw new Error('Landscape source run does not match the immutable artifact');
  if (manifest.snapshotSha256 !== snapshotSha256) throw new Error('Landscape source snapshot does not match the immutable artifact');
}

export function assertPinnedSource(
  plan: LandscapeShardPlan, sourceRunId: string, snapshotSha256: string,
): void {
  validatePinnedSource(sourceRunId, snapshotSha256);
  const expectedKeys = ['descriptors', 'includeArchive', 'snapshotSha256', 'sourceRunId'];
  if (JSON.stringify(Object.keys(plan).sort()) !== JSON.stringify(expectedKeys)) {
    throw new Error('Landscape shard must contain descriptor-only handoff fields');
  }
  if (plan.sourceRunId !== sourceRunId) throw new Error('Landscape shard source run does not match the immutable artifact');
  if (plan.snapshotSha256 !== snapshotSha256) throw new Error('Landscape shard snapshot does not match the immutable artifact');
  if (typeof plan.includeArchive !== 'boolean' || !Array.isArray(plan.descriptors)
    || plan.descriptors.some((key) => typeof key !== 'string' || !/^[a-f0-9]{64}$/u.test(key))
    || new Set(plan.descriptors).size !== plan.descriptors.length) {
    throw new Error('Landscape shard descriptor list is invalid');
  }
}

async function main() {
  const [command, input, third, fourth, admissionFile] = process.argv.slice(2);
  if (!input || !third) throw new Error('usage: job-og-landscape-proof.ts plan <snapshot> <output> <cache-root> | render <shard> <snapshot> <cache-root> | certify <source-manifest> <snapshot> <cache-root>');
  if (command === 'plan') {
    if (!fourth) throw new Error('Landscape plan needs an isolated cache root');
    const sourceRunId = process.env.SOURCE_RUN_ID ?? '';
    const snapshotSha256 = await sha256File(input);
    validatePinnedSource(sourceRunId, snapshotSha256);
    const jobs = landscapeProofJobs(input);
    const { directory, inventory } = prepareLandscapeOgInventory(process.cwd(), jobs, fourth);
    const coverage = inspectLandscapeCoverage(directory, inventory);
    const shards = partitionMissingDescriptors(coverage.missing, inventory.archive, sourceRunId, snapshotSha256);
    mkdirSync(third, { recursive: true });
    write(path.join(third, 'source.json'), { sourceRunId, snapshotSha256 });
    for (const [index, shard] of shards.entries()) write(path.join(third, `shard-${index}.json`), shard);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `has_missing=${coverage.missing.length > 0}\n`);
    console.log(JSON.stringify({ type: 'landscape-plan', jobs: inventory.jobs.length, archive: 1,
      missing: coverage.missing.length, verifiedBytes: coverage.bytesRead, verificationMs: coverage.elapsedMs }));
  } else if (command === 'render') {
    if (!fourth) throw new Error('Landscape render needs the exact source snapshot and isolated cache root');
    const plan = read(input) as LandscapeShardPlan;
    const sourceRunId = process.env.SOURCE_RUN_ID ?? '';
    assertPinnedSource(plan, sourceRunId, await sha256File(third));
    const prepared = prepareLandscapeOgInventory(
      process.cwd(), landscapeProofJobs(third), fourth,
    );
    const descriptorRows = new Map<string, { name: string; job?: JobMinimal }>();
    for (const [name, job] of prepared.jobsByName) descriptorRows.set(descriptorKey(name), { name, job });
    descriptorRows.set(descriptorKey(prepared.inventory.archive), { name: prepared.inventory.archive });
    if (plan.descriptors.some((key) => !descriptorRows.has(key))
      || plan.includeArchive !== plan.descriptors.includes(descriptorKey(prepared.inventory.archive))) {
      throw new Error('Landscape shard descriptors do not match the pinned source inventory');
    }
    const selected = plan.descriptors.map((key) => {
      const row = descriptorRows.get(key);
      if (!row) throw new Error(`Unknown landscape descriptor: ${key}`);
      return row;
    });
    const jobs = selected.filter((row) => row.name !== prepared.inventory.archive).map(({ job, name }) => {
      if (!job) throw new Error(`Landscape job descriptor has no source row: ${name}`);
      return job;
    });
    const expectedFiles = selected.map(({ name }) => name).sort();
    const directory = path.join(fourth, 'landscape');
    mkdirSync(directory, { recursive: true });
    if (readdirSync(directory).length) throw new Error('Landscape render shard must start empty');
    await renderJobOgImages(process.cwd(), jobs, {
      format: 'landscape', cacheRoot: fourth, cacheOnly: true, strict: true,
      outDir: null, includeArchive: plan.includeArchive,
    });
    const rendered = readdirSync(directory).sort();
    if (JSON.stringify(rendered) !== JSON.stringify(expectedFiles)) {
      throw new Error('Landscape shard did not render its exact descriptor set');
    }
    console.log(JSON.stringify({ type: 'landscape-render', entries: rendered.length }));
  } else if (command === 'certify') {
    if (!fourth) throw new Error('Landscape certification needs the exact source snapshot and isolated cache root');
    const manifest = read(input) as LandscapeSourceManifest;
    const sourceRunId = process.env.SOURCE_RUN_ID ?? '';
    const snapshotSha256 = await sha256File(third);
    assertSourceManifest(manifest, sourceRunId, snapshotSha256);
    const prepared = prepareLandscapeOgInventory(
      process.cwd(), landscapeProofJobs(third), fourth,
    );
    const proof = await certifyLandscapeCoverage(prepared.directory, prepared.inventory);
    const keep = new Set([...prepared.inventory.jobs, prepared.inventory.archive]);
    for (const entry of readdirSync(prepared.directory)) {
      if (entry.endsWith('.webp') && !keep.has(entry)) rmSync(path.join(prepared.directory, entry));
    }
    if (admissionFile) {
      const admission = landscapeAdmissionManifest(
        manifest, process.env.SOURCE_RUN_ATTEMPT ?? '', process.env.SOURCE_SHA ?? '',
        prepared, await sha256File(path.join(prepared.directory, LANDSCAPE_COVERAGE_RECEIPT)),
      );
      write(admissionFile, admission);
      const key = descriptorKey(JSON.stringify([...prepared.inventory.jobs, prepared.inventory.archive]));
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `inventory_key=${key}\n`);
    }
    console.log(JSON.stringify({ type: 'landscape-proof', sourceRunId, snapshotSha256, ...proof }));
  } else {
    throw new Error(`Unknown landscape proof command: ${command}`);
  }
}

if (isInvokedDirectly(import.meta.url)) await main();
