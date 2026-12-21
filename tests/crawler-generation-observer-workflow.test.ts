import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { GROUP_IDS } from '../scripts/lib/crawler-generation-contract.mjs';
import { collectRelativeImportClosure } from './helpers/collectRelativeImportClosure';

const ROOT = path.resolve(import.meta.dirname, '..');
const WORKFLOW_PATH = path.join(
  ROOT,
  '.github/corpus-workflows/observers/workflows/crawler-generation-observer-shadow.yml',
);

describe('portable crawler generation observer workflow', () => {
  it('uses exactly 25 workflow_run triggers and rejects legacy empty-token runs before runner allocation', () => {
    const doc = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
    expect(Object.keys(doc.on)).toEqual(['workflow_dispatch', 'workflow_run', 'schedule']);
    expect(doc.on.schedule).toEqual([{ cron: '23 2,8,14,20 * * *' }]);
    expect(doc.on.workflow_run.workflows).toEqual(GROUP_IDS.map(
      (group) => `Crawler Group ${group} (sparse cross-repo execution)`,
    ));
    expect(doc.jobs.probe.if).toContain("!startsWith(github.event.workflow_run.display_title, 'crawler-generation--group-')");
    expect(doc.on.workflow_dispatch.inputs).toMatchObject({
      generation_token: { required: true, type: 'string' },
      site_code_commit: { required: true, type: 'string' },
      registry_json: { required: true, type: 'string' },
    });
    expect(doc['run-name']).toContain('github.event.workflow_run.id');
    expect(doc.jobs.probe.steps[0].run).toContain('^crawler-generation-([1-9][0-9]*-[1-9][0-9]*)-group-');
    expect(doc.jobs.probe.steps[0].env.TRIGGER_RUN_ID).toBe('${{ github.event.workflow_run.id }}');
    expect(doc.jobs.probe.steps[0].run).toContain('.groups[$group].runId == $triggerRunId');
  });

  it('has read-only permissions, a pinned site checkout and no translate/repository dispatch', () => {
    const text = fs.readFileSync(WORKFLOW_PATH, 'utf8');
    const doc = YAML.parse(text);
    expect(doc.permissions).toEqual({ actions: 'read', contents: 'read' });
    const job: any = doc.jobs.sentinel;
    expect(job['timeout-minutes']).toBeLessThanOrEqual(15);
    const checkout = job.steps.find((step: any) => step.uses === 'actions/checkout@v7');
    expect(checkout.with.repository).toBe('valerielinc-ops/frontaliere-si-o-no');
    expect(checkout.with.ref).toBe('${{ inputs.site_code_commit }}');
    expect(checkout.with['persist-credentials']).toBe(false);
    const prepare = job.steps.find((step: any) => step.name === 'Validate and persist same-run sentinel');
    expect(prepare.env).toEqual({
      EXPECTED_GENERATION_TOKEN: '${{ inputs.generation_token }}',
      EXPECTED_SITE_CODE_COMMIT: '${{ inputs.site_code_commit }}',
    });
    expect(prepare.run).toContain('--expected-generation-token "$EXPECTED_GENERATION_TOKEN"');
    expect(prepare.run).toContain('--expected-site-code-commit "$EXPECTED_SITE_CODE_COMMIT"');
    expect(doc.jobs.probe.steps.some((step: any) => step.uses === 'actions/checkout@v7')).toBe(false);
    expect(doc.jobs.observe_event.concurrency).toEqual({
      group: 'crawler-generation-observer-${{ needs.probe.outputs.generation_token }}',
      'cancel-in-progress': true,
    });
    expect(text).not.toMatch(/translate-pending|gh workflow run|repository_dispatch|git push|contents:\s*write|actions:\s*write|secrets\./);
  });

  it('persists the same-run sentinel and bounded diagnostic report for 14 days', () => {
    const doc = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
    const steps: any[] = doc.jobs.sentinel.steps;
    const uploads = steps.filter((step) => step.uses === 'actions/upload-artifact@v7');
    expect(uploads).toHaveLength(2);
    expect(uploads[0].with).toMatchObject({
      name: 'crawler-generation-sentinel-${{ inputs.generation_token }}',
      'retention-days': 14,
      overwrite: true,
      'if-no-files-found': 'error',
    });
    expect(uploads[1].with).toMatchObject({
      name: 'crawler-generation-observer-${{ inputs.generation_token }}',
      'retention-days': 14,
      overwrite: true,
      'if-no-files-found': 'error',
    });
    const eventUpload = doc.jobs.observe_event.steps.find(
      (step: any) => step.uses === 'actions/upload-artifact@v7',
    );
    expect(eventUpload.with).toMatchObject({
      'retention-days': 14,
      overwrite: true,
      'if-no-files-found': 'error',
    });
  });

  it('sparse-checkout contains the complete observer import closure plus the generated roster', () => {
    const doc = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
    const observerImportClosure = collectRelativeImportClosure(ROOT, 'scripts/crawler-generation-observer.mjs');
    expect(observerImportClosure).toContain('scripts/lib/crawler-slice-integrity.mjs');
    const requiredPaths = [
      ...observerImportClosure,
      // Exact route ownership loads the shared resolver and canton data lazily.
      'build-plugins/shared/cantonResolvers.mjs',
      'data/canton-url-slugs.json',
      'scripts/ci/crawler-generation-roster.json',
    ].sort();
    for (const job of [doc.jobs.sentinel, doc.jobs.observe_event, doc.jobs.reconcile_scheduled]) {
      const checkout = job.steps.find((step: any) => step.uses === 'actions/checkout@v7');
      const sparsePaths = checkout.with['sparse-checkout']
        .split('\n')
        .map((value: string) => value.trim().replace(/^\//, ''))
        .filter(Boolean)
        .sort();
      expect(sparsePaths).toEqual(requiredPaths);
    }
  });

  it('every site-observer checkout is pinned to the commit under observation and keeps the minimal clone options', () => {
    const doc = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
    // Each job must read the site code that produced the observed generation,
    // never a moving branch: a drifted ref would let the observer report
    // success against code different from the generator's.
    const expectedRefs: Array<[string, string]> = [
      ['sentinel', '${{ inputs.site_code_commit }}'],
      ['observe_event', '${{ needs.probe.outputs.site_code_commit }}'],
      ['reconcile_scheduled', '${{ matrix.generation.site_code_commit }}'],
    ];
    for (const [jobId, expectedRef] of expectedRefs) {
      const steps: any[] = doc.jobs[jobId]?.steps ?? [];
      // A second, differently named checkout of the site repo (e.g. `ref: main`
      // into the same path) must not be able to bypass the pinned one.
      const siteCheckouts = steps.filter(
        (step) =>
          typeof step.uses === 'string' &&
          step.uses.startsWith('actions/checkout@') &&
          step.with?.repository === 'valerielinc-ops/frontaliere-si-o-no',
      );
      expect(siteCheckouts, `${jobId}: exactly one checkout of the site repository`).toHaveLength(1);
      const checkouts = steps.filter((step) => step.name === 'Checkout immutable site observer runtime');
      expect(checkouts, `${jobId}: exactly one named site-observer checkout`).toHaveLength(1);
      const [checkout] = checkouts;
      expect(checkout.uses, jobId).toBe('actions/checkout@v7');
      expect(checkout.with, jobId).toMatchObject({
        repository: 'valerielinc-ops/frontaliere-si-o-no',
        ref: expectedRef,
        'fetch-depth': 1,
        filter: 'blob:none',
        'persist-credentials': false,
        path: 'site-observer',
        'sparse-checkout-cone-mode': false,
      });
    }
  });

  it('fails closed when the GitHub contract response is unavailable or malformed', () => {
    const text = fs.readFileSync(WORKFLOW_PATH, 'utf8');
    const validatorStart = text.indexOf('validateObserverResponse()');
    const contractStart = text.indexOf('contract_response=');
    const groupValidationStart = text.indexOf('if ! expected_group_keys=', contractStart);
    expect(validatorStart).toBeGreaterThanOrEqual(0);
    expect(contractStart).toBeGreaterThan(validatorStart);
    expect(groupValidationStart).toBeGreaterThan(contractStart);

    const validator = text.slice(validatorStart, contractStart);
    const contractProbe = text.slice(contractStart, groupValidationStart);
    expect(validator).toContain('type == "object"');
    expect(validator).toContain('.encoding == "base64"');
    expect(validator).toContain('type == "string" and length > 0');
    expect(contractProbe).toContain('validateObserverResponse "$contract_response"');
    expect(contractProbe).toContain('::error::Generation contract is unavailable; observer probe failed closed.');
    expect(contractProbe).toContain('::error::Generation contract response is invalid; observer probe failed closed.');
    expect(contractProbe).toContain('::error::Generation contract cannot be decoded; observer probe failed closed.');
    expect(contractProbe).not.toContain('observer stays dormant');
    expect(contractProbe).toMatch(/Generation contract is unavailable[\s\S]*?exit 1/);
    expect(contractProbe).toMatch(/Generation contract response is invalid[\s\S]*?exit 1/);
    expect(contractProbe).toMatch(/Generation contract cannot be decoded[\s\S]*?exit 1/);
  });
  it('executes the probe fail-closed for invalid decoded contracts and accepts the generated group set', () => {
    const doc = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
    const run = doc.jobs.probe.steps[0].run;
    const validator = run.slice(run.indexOf('validateObserverResponse()'), run.indexOf('trigger_run='));
    const probe = run.slice(run.indexOf('contract_response='), run.indexOf('artifact_json='));
    const contract = JSON.parse(fs.readFileSync(path.join(ROOT, '.github/corpus-workflows/contract.json'), 'utf8'));
    const missingGroup = structuredClone(contract);
    missingGroup.artifacts = missingGroup.artifacts.filter((entry: any) => entry.file !== 'crawler-group-01.yml');
    const duplicateGroup = structuredClone(contract);
    duplicateGroup.artifacts.push(duplicateGroup.artifacts[0]);
    const malformedArtifact = structuredClone(contract);
    malformedArtifact.artifacts.push({ file: 42 });
    const payloads = [
      'foo', '{', 'null', '[]', '{}', JSON.stringify({ ...contract, artifacts: {} }),
      JSON.stringify(missingGroup), JSON.stringify(duplicateGroup), JSON.stringify(malformedArtifact),
      JSON.stringify(contract) + '\n{}', JSON.stringify(contract),
    ];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'observer-contract-'));
    try {
      for (const payload of payloads) {
        const response = path.join(root, 'response.json');
        const encoded = Buffer.from(payload).toString('base64');
        const content = payload === JSON.stringify(contract)
          ? encoded.match(/.{1,8}/g)?.join('\n')
          : encoded;
        fs.writeFileSync(response, JSON.stringify({ encoding: 'base64', content }));
        const result = spawnSync('bash', ['-c', `set -euo pipefail
          github_get_with_retry() { cp "$RESPONSE" "$1"; }
          ${validator}
          ${probe}
        `], {
          encoding: 'utf8',
          env: { ...process.env, RESPONSE: response, PROBE_ROOT: root, REPOSITORY: 'owner/repo', TRIGGER_HEAD_SHA: 'a'.repeat(40) },
        });
        const valid = payload === JSON.stringify(contract);
        expect(result.status, payload.slice(0, 80)).toBe(valid ? 0 : 1);
        if (!valid) expect(result.stdout).toContain('::error::');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

});
