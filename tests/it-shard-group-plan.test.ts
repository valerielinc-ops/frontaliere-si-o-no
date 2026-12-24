import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createItShardGroupPlan,
  IT_SHARD_GROUP_IDS,
  validateItShardGroupPlan,
} from '../scripts/ci/it-shard-group-plan.mjs';
import { packageItShardValidationBatches } from '../scripts/ci/package-it-shard-validation-batches.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SLUGS = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/lib/section-shard-slugs.json'), 'utf8'));

function writeFiles(root: string, count: number) {
  fs.mkdirSync(root, { recursive: true });
  for (let index = 0; index < count; index += 1) {
    fs.writeFileSync(path.join(root, `${index}.html`), `page ${index}`);
  }
}

describe('IT section shard group plan', () => {
  it('keeps Zurich and Switzerland alone and balances the remaining sections by file count', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'it-shard-groups-'));
    const dist = path.join(temp, 'dist');
    try {
      const sections = ['zurigo', 'svizzera', 'ticino', 'argovia', 'berna', 'ginevra', 'lucerna'];
      const sizes: Record<string, number> = {
        zurigo: 40,
        svizzera: 30,
        ticino: 20,
        argovia: 9,
        berna: 8,
        ginevra: 7,
        lucerna: 6,
      };
      for (const section of sections) writeFiles(path.join(dist, SLUGS[section].it), sizes[section]);

      const plan = createItShardGroupPlan({
        repoRoot: ROOT,
        distDir: dist,
        sections,
        sourceRunId: '12345',
        sourceSha: 'a'.repeat(40),
        buildId: '98765',
      });

      expect(plan.groups.map((group) => group.id)).toEqual(IT_SHARD_GROUP_IDS);
      expect(plan.groups.find((group) => group.id === 'zurigo')?.sections).toEqual(['zurigo']);
      expect(plan.groups.find((group) => group.id === 'svizzera')?.sections).toEqual(['svizzera']);
      expect(plan.groups.flatMap((group) => group.sections).sort()).toEqual([...sections].sort());
      expect(plan.fileCounts).toMatchObject(sizes);
      expect(validateItShardGroupPlan(plan, {
        sourceRunId: '12345',
        sourceSha: 'a'.repeat(40),
        buildId: '98765',
      })).toEqual({ valid: true, errors: [] });
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('rejects identity drift and duplicate or missing section assignment', () => {
    const plan = {
      schemaVersion: 1,
      kind: 'it-shard-push-group-plan',
      sourceRunId: '12345',
      sourceSha: 'a'.repeat(40),
      buildId: '98765',
      requiredSections: ['zurigo'],
      groups: IT_SHARD_GROUP_IDS.map((id) => ({
        id,
        sections: id === 'zurigo' ? ['zurigo'] : [],
        files: id === 'zurigo' ? 1 : 0,
      })),
    };
    expect(validateItShardGroupPlan(plan, { sourceRunId: '12345', sourceSha: 'b'.repeat(40) }).valid).toBe(false);
    plan.groups.find((group) => group.id === 'small-1')!.sections.push('zurigo');
    expect(validateItShardGroupPlan(plan).errors).toContain('group sections do not partition requiredSections');
  });

  it('fails closed when the required section set is empty', () => {
    expect(() => createItShardGroupPlan({
      repoRoot: ROOT,
      sections: [],
      sourceRunId: '12345',
      sourceSha: 'a'.repeat(40),
      buildId: '98765',
    })).toThrow('non-empty required section set');

    const emptyPlan = {
      schemaVersion: 1,
      kind: 'it-shard-push-group-plan',
      sourceRunId: '12345',
      sourceSha: 'a'.repeat(40),
      buildId: '98765',
      requiredSections: [],
      groups: IT_SHARD_GROUP_IDS.map((id) => ({ id, sections: [], files: 0 })),
    };
    expect(validateItShardGroupPlan(emptyPlan).errors).toContain('requiredSections is empty or missing');

    const malformedPlan = {
      ...emptyPlan,
      requiredSections: [false],
      groups: IT_SHARD_GROUP_IDS.map((id) => ({
        id,
        sections: id === 'small-1' ? [false] : [],
        files: id === 'small-1' ? 1 : 0,
      })),
    };
    expect(validateItShardGroupPlan(malformedPlan).errors).toContain('requiredSections contains an invalid section key');
  });

  it('fails a publisher group with an empty assignment before attempting a shard push', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'it-shard-empty-group-'));
    const planFile = path.join(temp, 'plan.json');
    const plan = {
      schemaVersion: 1,
      kind: 'it-shard-push-group-plan',
      sourceRunId: '12345',
      sourceSha: 'a'.repeat(40),
      buildId: '98765',
      requiredSections: ['ticino'],
      groups: IT_SHARD_GROUP_IDS.map((id) => ({
        id,
        sections: id === 'small-1' ? ['ticino'] : [],
        files: id === 'small-1' ? 1 : 0,
      })),
    };
    fs.writeFileSync(planFile, JSON.stringify(plan));
    try {
      let failure: any;
      try {
        execFileSync('bash', ['scripts/ci/push-it-shard-group.sh', 'zurigo'], {
          cwd: ROOT,
          env: {
            ...process.env,
            IT_SHARD_PLAN_FILE: planFile,
            SOURCE_RUN_ID: '12345',
            SOURCE_SHA: 'a'.repeat(40),
            DEPLOY_BUILD_ID: '98765',
            CDN_JOB_START_EPOCH: String(Math.floor(Date.now() / 1000)),
            RUNNER_TEMP: temp,
          },
          stdio: 'pipe',
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeDefined();
      expect(failure.status).toBe(2);
      expect(`${String(failure.stdout)}${String(failure.stderr)}`).toContain('has an empty assigned section set');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('rejects malformed required sections before rewriting validation batches', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'it-shard-validation-batches-invalid-plan-'));
    const planFile = path.join(temp, 'plan.json');
    const outDir = path.join(temp, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'keep.txt'), 'keep');
    const plan = {
      schemaVersion: 1,
      kind: 'it-shard-push-group-plan',
      sourceRunId: '12345',
      sourceSha: 'a'.repeat(40),
      buildId: '98765',
      requiredSections: [false],
      groups: IT_SHARD_GROUP_IDS.map((id) => ({
        id,
        sections: id === 'small-1' ? [false] : [],
        files: id === 'small-1' ? 1 : 0,
      })),
    };
    fs.writeFileSync(planFile, JSON.stringify(plan));

    try {
      expect(() => packageItShardValidationBatches({
        planFile,
        tarDir: path.join(temp, 'tars'),
        outDir,
      })).toThrow('requiredSections contains an invalid section key');
      expect(fs.readFileSync(path.join(outDir, 'keep.txt'), 'utf8')).toBe('keep');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('hard-links the section tars into batch dirs instead of copying them (ENOSPC, run 43237316438)', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'it-shard-validation-batches-link-'));
    const tarDir = path.join(temp, 'tars');
    const outDir = path.join(temp, 'out');
    fs.mkdirSync(tarDir, { recursive: true });
    const tar = path.join(tarDir, 'ticino-dist-it.tar');
    fs.writeFileSync(tar, 'tar-bytes');
    const planFile = path.join(temp, 'plan.json');
    fs.writeFileSync(planFile, JSON.stringify({
      schemaVersion: 1,
      kind: 'it-shard-push-group-plan',
      sourceRunId: '12345',
      sourceSha: 'a'.repeat(40),
      buildId: '98765',
      requiredSections: ['ticino'],
      groups: IT_SHARD_GROUP_IDS.map((id) => ({
        id,
        sections: id === 'small-1' ? ['ticino'] : [],
        files: id === 'small-1' ? 1 : 0,
      })),
    }));

    try {
      const summary = packageItShardValidationBatches({ planFile, tarDir, outDir });
      const batch = Object.entries(summary).find(([, files]) => (files as string[]).includes('ticino-dist-it.tar'))?.[0];
      expect(batch).toBeDefined();
      const linked = path.join(outDir, String(batch), 'ticino-dist-it.tar');
      expect(fs.readFileSync(linked, 'utf8')).toBe('tar-bytes');
      // Same inode: no extra bytes on the runner disk, and the source tar stays.
      expect(fs.statSync(linked).ino).toBe(fs.statSync(tar).ino);
      expect(fs.existsSync(tar)).toBe(true);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('fails final assembly when jq cannot read the required section set', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'it-shard-assembly-jq-failure-'));
    const runnerTemp = path.join(temp, 'runner');
    const planDir = path.join(runnerTemp, 'it-publish-plan');
    const rootParts = path.join(runnerTemp, 'it-publish-root');
    const fakeBin = path.join(temp, 'bin');
    fs.mkdirSync(planDir, { recursive: true });
    fs.mkdirSync(rootParts, { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });

    const plan = {
      schemaVersion: 1,
      kind: 'it-shard-push-group-plan',
      sourceRunId: '12345',
      sourceSha: 'a'.repeat(40),
      buildId: '98765',
      requiredSections: ['ticino'],
      groups: IT_SHARD_GROUP_IDS.map((id) => ({
        id,
        sections: id === 'small-1' ? ['ticino'] : [],
        files: id === 'small-1' ? 1 : 0,
      })),
    };
    fs.writeFileSync(path.join(planDir, 'it-shard-group-plan.json'), JSON.stringify(plan));
    fs.writeFileSync(path.join(planDir, 'locale-sitemap-manifest-it.json'), '{}\n');
    fs.writeFileSync(path.join(rootParts, 'it-publish-root.tar.zst'), 'fixture');
    fs.writeFileSync(path.join(fakeBin, 'jq'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(fakeBin, 'zstd'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(fakeBin, 'tar'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    try {
      let failure: any;
      try {
        execFileSync('bash', ['scripts/ci/assemble-it-publish-root.sh'], {
          cwd: ROOT,
          env: {
            ...process.env,
            PATH: `${fakeBin}:${process.env.PATH}`,
            RUNNER_TEMP: runnerTemp,
          },
          stdio: 'pipe',
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeDefined();
      expect(failure.status, String(failure.stderr)).toBe(1);
      expect(`${String(failure.stdout)}${String(failure.stderr)}`).toContain('cannot read required IT sections from the publish plan');
      expect(`${String(failure.stdout)}${String(failure.stderr)}`).not.toContain('[it-publish] root extracted');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('assembles the root when every required IT section has its ok-marker and manifest, and fails when one is absent', () => {
    const sections = ['ticino', 'articolisvizzera'];
    const run = (withMarkerFor: string[], linkFails = false) => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'it-shard-assembly-markers-'));
      const runnerTemp = path.join(temp, 'runner');
      const planDir = path.join(runnerTemp, 'it-publish-plan');
      const rootParts = path.join(runnerTemp, 'it-publish-root');
      const results = path.join(runnerTemp, 'it-shard-results', 'g');
      const resultTars = path.join(results, 'it-shard-results');
      const fakeBin = path.join(temp, 'bin');
      fs.mkdirSync(planDir, { recursive: true });
      fs.mkdirSync(rootParts, { recursive: true });
      fs.mkdirSync(path.join(results, 'shard-content-manifests', 'it'), { recursive: true });
      fs.mkdirSync(resultTars, { recursive: true });
      fs.mkdirSync(fakeBin, { recursive: true });
      const plan = {
        schemaVersion: 1,
        kind: 'it-shard-push-group-plan',
        sourceRunId: '12345',
        sourceSha: 'a'.repeat(40),
        buildId: '98765',
        requiredSections: sections,
        groups: IT_SHARD_GROUP_IDS.map((id) => ({
          id,
          sections: id === 'small-1' ? sections : [],
          files: id === 'small-1' ? 2 : 0,
        })),
      };
      fs.writeFileSync(path.join(planDir, 'it-shard-group-plan.json'), JSON.stringify(plan));
      fs.writeFileSync(path.join(planDir, 'locale-sitemap-manifest-it.json'), '{}\n');
      fs.writeFileSync(path.join(rootParts, 'it-publish-root.tar.zst'), 'fixture');
      fs.writeFileSync(path.join(fakeBin, 'zstd'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      fs.writeFileSync(path.join(fakeBin, 'tar'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      for (const section of withMarkerFor) {
        fs.writeFileSync(path.join(results, `shard-ok-${section}-it`), '');
        fs.writeFileSync(path.join(results, 'shard-content-manifests', 'it', `${section}.json`), '{}\n');
        fs.writeFileSync(path.join(resultTars, `${section}-dist-it.tar`), `tar of ${section}`);
      }
      // What ln does across filesystems: the copy must take over.
      if (linkFails) fs.writeFileSync(path.join(fakeBin, 'ln'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      try {
        let out = '';
        let status = 0;
        try {
          out = String(execFileSync('bash', ['scripts/ci/assemble-it-publish-root.sh'], {
            cwd: ROOT,
            env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, RUNNER_TEMP: runnerTemp },
            stdio: 'pipe',
          }));
        } catch (error: any) {
          status = error.status ?? 1;
          out = `${String(error.stdout)}${String(error.stderr)}`;
        }
        const tars = withMarkerFor.map((section) => {
          const target = path.join(runnerTemp, `${section}-dist-it.tar`);
          if (!fs.existsSync(target)) return { content: '', linked: false };
          return {
            content: fs.readFileSync(target, 'utf8'),
            linked: fs.statSync(target).ino === fs.statSync(path.join(resultTars, `${section}-dist-it.tar`)).ino,
          };
        });
        return { status, out, tars };
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    };

    const complete = run(sections);
    expect(complete.status, complete.out).toBe(0);
    expect(complete.out).toContain('[it-publish] root extracted');
    // The tars are handed over as hard links, not rewritten, and the disk is logged.
    expect(complete.tars).toEqual(sections.map((section) => ({ content: `tar of ${section}`, linked: true })));
    expect(complete.out).toMatch(/\[publish-disk\] it-assemble-before-tars avail_gib=\d+/);
    expect(complete.out).toMatch(/\[publish-disk\] it-assemble-after-tars avail_gib=\d+/);

    const copied = run(sections, true);
    expect(copied.status, copied.out).toBe(0);
    expect(copied.tars).toEqual(sections.map((section) => ({ content: `tar of ${section}`, linked: false })));

    const missing = run(['ticino']);
    expect(missing.status).not.toBe(0);
    expect(missing.out).toContain('missing the required ok-marker for articolisvizzera');
    expect(missing.out).not.toContain('[it-publish] root extracted');
  });
});
