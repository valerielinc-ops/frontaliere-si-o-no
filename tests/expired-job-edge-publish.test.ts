import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createExpiredJobEdgeDatasetWriter } from '../scripts/lib/expired-job-edge-dataset-writer.mjs';
import { createExpiredJobEdgeUploadPlan, liveManifestIsActive, supersededExpiredJobEdgeGenerations } from '../scripts/publish-expired-job-edge-dataset.mjs';

const TEMPLATE = [
  '__FT_EDGE_TITLE__',
  '__FT_EDGE_SOCIAL_TITLE__',
  '__FT_EDGE_DESCRIPTION__',
  '__FT_EDGE_SOCIAL_DESCRIPTION__',
  '__FT_EDGE_CANONICAL_PATH__',
  '__FT_EDGE_HREFLANG__',
  '__FT_EDGE_JSONLD__',
  '__FT_EDGE_DATA__',
  '__FT_EDGE_BODY__',
  '__FT_EDGE_AD_SNIPPET__',
].join('|');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('expired job edge R2 publisher plan', () => {
  it('publishes each locale dataset after its build and before the IT source handoff', () => {
    const deploy = fs.readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
    const buildIndex = deploy.indexOf('- name: Build (BUILD_LOCALE=${{ matrix.locale }})');
    const publishIndex = deploy.indexOf('- name: Publish expired-job edge dataset (before section shard deltas)');
    const sourceHandoffIndex = deploy.indexOf('- name: Package IT publication source artifacts');
    const publishStep = deploy.slice(publishIndex, deploy.indexOf('\n      - name:', publishIndex + 1));

    expect(buildIndex).toBeGreaterThanOrEqual(0);
    expect(publishIndex).toBeGreaterThan(buildIndex);
    expect(sourceHandoffIndex).toBeGreaterThan(publishIndex);
    expect(publishStep).toContain("if: steps.build_step.outcome == 'success'");
    expect(publishStep).toContain('node scripts/publish-expired-job-edge-dataset.mjs');
    expect(publishStep).not.toContain('matrix.locale ==');
    expect(publishStep).not.toContain('continue-on-error');
  });

  it('accepts the edge record before skipping the full static soft-landing body', () => {
    const plugin = fs.readFileSync(new URL('../build-plugins/jobsSeoPagesPlugin.ts', import.meta.url), 'utf8');
    const edgeRecord = plugin.indexOf('const added = writer.addPage(relPath, section, {');
    const skipGate = plugin.indexOf('shouldSkipExpiredJobStaticPage({', edgeRecord);
    const staticSkip = plugin.indexOf('if (skipStaticForExpiredJobEdge && !expiredCacheKeys.has(expiredJobEdgeCacheKey)) {', skipGate);
    const staticBody = plugin.indexOf('const staticBodyParts: string[] = [];', staticSkip);

    expect(edgeRecord).toBeGreaterThanOrEqual(0);
    expect(skipGate).toBeGreaterThan(edgeRecord);
    expect(staticSkip).toBeGreaterThan(skipGate);
    expect(staticBody).toBeGreaterThan(staticSkip);
    expect(plugin).toContain('requestedSections: expiredJobEdgeRequestedSections');
    expect(plugin).toContain('expiredJobEdgeStaticSkipPaths.add(canonicalPath)');

    const staticSkipCheck = plugin.indexOf('Expired-job edge rollout cannot remove a path already claimed by another page:', staticSkip);
    const finalManifestCheck = plugin.indexOf('Expired-job edge path was emitted statically after suppression:');
    expect(plugin.slice(staticSkip, staticSkipCheck)).toContain('pathWasEmitted(targets.indexPath)');
    expect(plugin.slice(finalManifestCheck - 500, finalManifestCheck)).toContain('pathWasEmitted(targets.indexPath)');
    // A path owned by another page is never recorded, so it cannot trip the check above.
    const freePathCheck = plugin.lastIndexOf("!writeSoftLandingPage(relPath.slice(1), '', false, locale, true)", edgeRecord);
    expect(freePathCheck).toBeGreaterThan(plugin.lastIndexOf('if (expiredJobEdgeSelected || expiredJobEdgeRequestedSections.length > 0) {', edgeRecord));
    expect(plugin).toContain('const pathWasEmitted = (filePath: string): boolean => pathWasClaimed(filePath) || fs.existsSync(filePath);');
  });

  it('uploads immutable shards first and publishes the mutable manifest last', () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-job-edge-publish-'));
    tempDirs.push(distDir);
    const writer = createExpiredJobEdgeDatasetWriter({
      distDir,
      locale: 'en',
      generation: 'build-123',
      template: TEMPLATE,
      coverage: { complete: true },
      requestedSections: [],
    });
    writer.addPage('/en/find-jobs-zurich/expired-engineer/', 'zurigo', { title: 'Engineer' });
    const { manifest } = writer.finish();

    const plan = createExpiredJobEdgeUploadPlan({ distDir, manifest, cdnBase: 'https://cdn.example.test' });
    expect(plan.at(-1)).toMatchObject({
      kind: 'manifest',
      cdnKey: '/edge/expired-jobs/v1/en/manifest.json',
      cacheControl: 'public, max-age=60',
    });
    expect(plan.slice(0, -1)).toHaveLength(1);
    expect(plan[0]).toMatchObject({
      kind: 'shard',
      cdnKey: `/edge/expired-jobs/v1/en/build-123/${manifest.shardIds[0]}.json`,
      cacheControl: 'public, max-age=31536000, immutable',
    });
  });

  it('removes only generations older than the previous one', () => {
    const listed = ['run-100-1/', 'run-100-2/', 'run-101-1/', 'run-102-1/', 'run-103-1/', 'local-5-1/', 'manifest.json', ''];
    expect(supersededExpiredJobEdgeGenerations(listed, 'run-102-1')).toEqual(['run-100-2', 'run-100-1']);
    expect(supersededExpiredJobEdgeGenerations(['run-101-1/', 'run-102-1/'], 'run-102-1')).toEqual([]);
    expect(supersededExpiredJobEdgeGenerations(listed, 'local-9-1')).toEqual([]);
  });

  it('stops the deploy on a failed upload only when a section is active', () => {
    const script = fileURLToPath(new URL('../scripts/publish-expired-job-edge-dataset.mjs', import.meta.url));
    // The script asks the CDN for the live manifest: answer 404 without the network.
    const offlineCdn = 'data:text/javascript,globalThis.fetch=async()=>new Response(null,{status:404})';
    const publish = (requestedSections: string[], withPage = true) => {
      const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-job-edge-upload-fails-'));
      tempDirs.push(distDir);
      const writer = createExpiredJobEdgeDatasetWriter({
        distDir: path.join(distDir, 'dist'), locale: 'it', generation: 'run-1-1', template: TEMPLATE,
        coverage: { complete: true }, requestedSections,
      });
      if (withPage) writer.addPage('/cerca-lavoro-zurigo/expired-engineer/', 'zurigo', { title: 'Ingegnere' });
      writer.finish();
      // No R2 credentials: the directory upload exits 1 before any network call.
      const result = spawnSync(process.execPath, ['--import', offlineCdn, script], {
        cwd: distDir, encoding: 'utf8', env: { PATH: process.env.PATH, BUILD_LOCALE: 'it' },
      });
      return { ...result, localDatasetLeft: fs.existsSync(path.join(distDir, 'dist/edge/expired-jobs/v1/it')) };
    };
    const inactive = publish([]);
    expect(inactive.status).toBe(0);
    expect(inactive.stderr).toContain('no section is active, deploy continues');
    expect(inactive.localDatasetLeft).toBe(false);
    const manifestOnly = publish([], false);
    expect(manifestOnly.status).toBe(0);
    expect(manifestOnly.stderr).toContain('no section is active, deploy continues');
    const active = publish(['zurigo']);
    expect(active.status).toBe(1);
    expect(active.stderr).toContain('R2 upload failed');
  });

  it('treats the live manifest as inactive only on a clear answer', async () => {
    const entry = { cdnKey: '/edge/expired-jobs/v1/it/manifest.json' };
    const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
    expect(await liveManifestIsActive(entry, answer(404, {}))).toBe(false);
    expect(await liveManifestIsActive(entry, answer(200, { activeSections: [] }))).toBe(false);
    expect(await liveManifestIsActive(entry, answer(200, { activeSections: ['zurigo'] }))).toBe(true);
    expect(await liveManifestIsActive(entry, answer(200, {}))).toBe(true);
    expect(await liveManifestIsActive(entry, answer(503, {}))).toBe(true);
    expect(await liveManifestIsActive(entry, async () => { throw new Error('offline'); })).toBe(true);
  });

  it('refuses to purge anything that is not a dataset generation', () => {
    const script = fileURLToPath(new URL('../scripts/lib/upload-cdn-json-dir.sh', import.meta.url));
    for (const prefix of ['images', 'edge/expired-jobs/v1/it', 'edge/expired-jobs/v1/it/run-1-1/../..', 'edge/expired-jobs/v1/xx/run-1-1']) {
      const result = spawnSync('bash', [script, 'purge', prefix], { encoding: 'utf8', env: { PATH: process.env.PATH } });
      expect(result.status, prefix).toBe(1);
      expect(result.stderr, prefix).toContain('refusing to purge');
    }
  });

  it('rejects an active manifest whose evidence is incomplete or whose shard is missing', () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-job-edge-publish-invalid-'));
    tempDirs.push(distDir);
    const writer = createExpiredJobEdgeDatasetWriter({
      distDir,
      locale: 'it',
      generation: 'build-124',
      template: TEMPLATE,
      coverage: { complete: false },
      requestedSections: [],
    });
    const { manifest } = writer.finish();
    expect(() => createExpiredJobEdgeUploadPlan({
      distDir,
      manifest: { ...manifest, availableSections: ['zurigo'], activeSections: ['zurigo'] },
    })).toThrow(/complete evidence/);
    expect(() => createExpiredJobEdgeUploadPlan({
      distDir,
      manifest: { ...manifest, shardIds: ['000'], pageCount: 1 },
    })).toThrow(/Missing expired-job edge shard/);
  });
});
