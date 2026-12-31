import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  findStaleFirstAttemptReferences,
  findUploadArtifactStepsWithoutRetry,
  UPLOAD_ARTIFACT_RETRY_ALLOWED,
} from '../scripts/lib/upload-artifact-retry-contract.mjs';

type Step = Record<string, any>;
type Workflow = { jobs: Record<string, { steps?: Step[] }> };

const workflow = YAML.parse(
  readFileSync(new URL('../.github/workflows/deploy-publish.yml', import.meta.url), 'utf8'),
) as Workflow;
const isUpload = (step: Step) => String(step.uses ?? '').startsWith('actions/upload-artifact@');

const firstAttemptNames = [
  'Upload exact vacancy evidence plan for this publisher attempt',
  'Upload durable R2 OG manifest artifact',
  'Upload compact exact vacancy pack and accepted Git evidence',
  'Upload exact vacancy native upload identity',
  'Upload IT section group results and ok-markers',
  'Upload shard batch 1 dist for post-deploy validation',
  'Upload shard batch 2 dist for post-deploy validation',
  'Upload shard batch 3 dist for post-deploy validation',
  'Upload shard batch 4 dist for post-deploy validation',
  'Upload shard batch 5 dist for post-deploy validation',
  'Upload shard batch 6 dist for post-deploy validation',
  'Upload IT section content manifest',
  'Upload selected final native vacancy metadata',
  'Upload Pages artifact (compression-level 9)',
  'Upload sitemaps bundle artifact',
  'Upload pre-deploy snapshot for post-deploy validation',
  'Upload dist-size-history + url-first-seen for the history commit',
  'Upload sitemap page manifest for publisher gate',
  'Upload IT publish provenance',
  'Upload compact exact vacancy pack and accepted Git evidence',
  'Upload exact vacancy native upload identity',
  'Upload shard batch 1 dist for post-deploy validation',
  'Upload shard batch 2 dist for post-deploy validation',
  'Upload shard batch 3 dist for post-deploy validation',
  'Upload shard batch 4 dist for post-deploy validation',
  'Upload shard batch 5 dist for post-deploy validation',
  'Upload shard batch 6 dist for post-deploy validation',
  'Upload non-IT section content manifest',
  'Upload selected final native vacancy metadata',
  'Upload locale shard dist for post-deploy validation',
  'Upload advisory shard push verification report',
  'Upload non-IT locale publish provenance',
];
const nonBlockingUploadNames = [
  'Upload selected final native vacancy metadata',
  'Upload selected final native vacancy metadata',
  'Upload exact vacancy evidence plan for this publisher attempt',
  'Upload compact exact vacancy pack and accepted Git evidence',
  'Upload exact vacancy native upload identity',
  'Upload compact exact vacancy pack and accepted Git evidence',
  'Upload exact vacancy native upload identity',
  'Upload durable R2 OG manifest artifact',
  'Upload shard batch 1 dist for post-deploy validation',
  'Upload shard batch 2 dist for post-deploy validation',
  'Upload shard batch 3 dist for post-deploy validation',
  'Upload shard batch 4 dist for post-deploy validation',
  'Upload shard batch 5 dist for post-deploy validation',
  'Upload shard batch 6 dist for post-deploy validation',
  'Upload dist-size-history + url-first-seen for the history commit',
  'Upload IT publish provenance',
  'Upload shard batch 1 dist for post-deploy validation',
  'Upload shard batch 2 dist for post-deploy validation',
  'Upload shard batch 3 dist for post-deploy validation',
  'Upload shard batch 4 dist for post-deploy validation',
  'Upload shard batch 5 dist for post-deploy validation',
  'Upload shard batch 6 dist for post-deploy validation',
  'Upload locale shard dist for post-deploy validation',
  'Upload advisory shard push verification report',
  'Upload non-IT locale publish provenance',
];
const blockingUploadNames = [
  'Upload IT section group results and ok-markers',
  'Upload IT section content manifest',
  'Upload Pages artifact (compression-level 9)',
  'Upload sitemaps bundle artifact',
  'Upload pre-deploy snapshot for post-deploy validation',
  'Upload sitemap page manifest for publisher gate',
  'Upload non-IT section content manifest',
];
const nonBlockingUploadNameSet = new Set(nonBlockingUploadNames);
const blockingUploadNameSet = new Set(blockingUploadNames);
const expectedRetryNames = new Set(firstAttemptNames.map((name) => `Retry ${name}`));
const sortNames = (names: string[]) => [...names].sort();

describe('deploy-publish.yml artifact upload retry contract', () => {
  it('retries all 32 exact uploads without exceptions or stale first-attempt references', () => {
    expect(UPLOAD_ARTIFACT_RETRY_ALLOWED).toEqual([]);
    expect(findUploadArtifactStepsWithoutRetry(workflow, {
      allowed: UPLOAD_ARTIFACT_RETRY_ALLOWED,
    })).toEqual([]);
    expect(findStaleFirstAttemptReferences(workflow)).toEqual([]);

    const uploads = Object.values(workflow.jobs).flatMap((job) => (job.steps ?? []).filter(isUpload));
    const firstAttempts = uploads.filter((step) => !String(step.name ?? '').startsWith('Retry '));
    const retries = Object.values(workflow.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => expectedRetryNames.has(String(step.name ?? '')));

    expect(uploads).toHaveLength(64);
    expect(firstAttempts).toHaveLength(32);
    expect(retries).toHaveLength(32);
    expect(firstAttempts.map((step) => step.name)).toEqual(firstAttemptNames);

    const retryUploadNames = retries.map((step) => String(step.name).replace(/^Retry /, ''));
    const expectedOriginalNames = [
      ...nonBlockingUploadNames,
      ...blockingUploadNames,
    ];
    expect(sortNames(expectedOriginalNames)).toEqual(sortNames(firstAttemptNames));
    expect(sortNames(retryUploadNames)).toEqual(sortNames(expectedOriginalNames));

    const nonBlockingRetries = retries.filter((step) =>
      nonBlockingUploadNameSet.has(String(step.name).replace(/^Retry /, '')));
    const blockingRetries = retries.filter((step) =>
      blockingUploadNameSet.has(String(step.name).replace(/^Retry /, '')));
    expect(nonBlockingRetries).toHaveLength(25);
    expect(nonBlockingRetries.every((step) => step['continue-on-error'] === true)).toBe(true);
    expect(blockingRetries).toHaveLength(7);
    for (const retry of blockingRetries) {
      expect(retry).not.toHaveProperty('continue-on-error');
    }
  });

  it('keeps retry IDs unique per job and retry steps as upload-artifact actions without run blocks', () => {
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      const steps = job.steps ?? [];
      const jobIds = steps.map((step) => step.id).filter((id) => typeof id === 'string');
      expect(new Set(jobIds).size, jobName + ' step ids must be unique').toBe(jobIds.length);

      const firstAttempts = steps.filter((step) => isUpload(step)
        && !String(step.name ?? '').startsWith('Retry '));
      const firstIds = firstAttempts.map((step) => step.id);
      expect(firstIds.every((id) => typeof id === 'string' && id.trim().length > 0), jobName)
        .toBe(true);
      expect(new Set(firstIds).size, jobName + ' first-attempt upload ids must be unique')
        .toBe(firstIds.length);

      const retries = steps.filter((step) => expectedRetryNames.has(String(step.name ?? '')));
      expect(retries.every(isUpload), jobName + ' artifact retry steps must use upload-artifact')
        .toBe(true);
      const retryIds = retries.map((step) => step.id);
      expect(retryIds.every((id) => typeof id === 'string' && id.trim().length > 0), jobName)
        .toBe(true);
      expect(new Set(retryIds).size, jobName + ' retry ids must be unique')
        .toBe(retryIds.length);

      for (const retry of retries) {
        const index = steps.indexOf(retry);
        const firstAttempt = steps[index - 1];
        expect(isUpload(firstAttempt), retry.name + ' must immediately follow its first attempt')
          .toBe(true);
        expect(isUpload(retry), retry.name + ' must use upload-artifact').toBe(true);
        expect(retry.id).toBe(firstAttempt.id + '-retry');
        expect(String(retry.uses)).toMatch(/^actions\/upload-artifact@/);
        expect(retry).not.toHaveProperty('run');

        if (String(retry.name).startsWith('Retry Upload shard batch ')) {
          expect(retry.with.name).toContain('-retry-${{ github.run_attempt }}');
          expect(retry.with).not.toHaveProperty('overwrite');
        }

        const originalName = String(retry.name).replace(/^Retry /, '');
        if (nonBlockingUploadNameSet.has(originalName)) {
          expect(retry['continue-on-error']).toBe(true);
        } else {
          expect(blockingUploadNameSet.has(originalName)).toBe(true);
          expect(retry).not.toHaveProperty('continue-on-error');
        }
      }
    }
  });

  it('keeps every upload retry condition free of mixed expression delimiters', () => {
    const retrySteps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? [])
      .filter((step) => String(step.name ?? '').startsWith('Retry Upload '));
    for (const retry of retrySteps) {
      const retryIf = String(retry.if ?? '');
      expect(retryIf, retry.name + ' must not mix ${{ }} with surrounding if text')
        .not.toContain('${{');
    }
  });

  it('keeps every upload retry condition free of its own step ID', () => {
    const retrySteps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? [])
      .filter((step) => String(step.name ?? '').startsWith('Retry Upload '));
    for (const retry of retrySteps) {
      const retryIf = String(retry.if ?? '');
      if (typeof retry.id === 'string') {
        expect(retryIf, retry.name + ' must not refer to its own step id')
          .not.toContain(`steps.${retry.id}.`);
      }
    }
  });

  it('keeps upload artifact IDs unique across all jobs', () => {
    const allSteps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
    const uploadIds = allSteps.filter(isUpload).map((step) => step.id);
    expect(uploadIds.every((id) => typeof id === 'string' && id.trim().length > 0)).toBe(true);
    expect(new Set(uploadIds).size).toBe(uploadIds.length);
  });
});
