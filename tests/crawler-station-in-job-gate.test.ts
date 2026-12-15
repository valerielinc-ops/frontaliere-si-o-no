import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import YAML from 'yaml';
import { describe, expect, it, vi } from 'vitest';
import {
  checkCrawlerGenerationToken, requireStationCrawlerJobAdmission, sealStationCrawlerJobTerminal, stationCrawlerJobIdentity,
} from '../scripts/check-crawler-generation-token.mjs';
import { projectCrawlerStationWorkflow } from '../scripts/project-crawler-station-workflow.mjs';

import { createGroupTerminalManifest, GROUP_IDS, SITE_REPOSITORY } from '../scripts/lib/crawler-generation-contract.mjs';
import { readHeldStationCrawlerCohort } from '../scripts/lib/crawler-slot-launcher.mjs';
import { readHeldStationTerminalReceipt, readStationJobTerminal } from '../scripts/lib/crawler-station-terminal-receipt.mjs';

const generation = '91825-1';
const ref = 'refs/heads/crawler-generation-shadow-' + generation;
const siteSha = 'b'.repeat(40);
const workflow = 'labadmin/frontaliere-articles/.forgejo/workflows/crawler-group-01.yml@' + ref;
const env = {
  CRAWLER_GENERATION_TOKEN: generation,
  CRAWLER_STATION_WORKFLOW_REF: workflow,
  CRAWLER_STATION_REPOSITORY_ID: '13',
  GITHUB_REPOSITORY: 'labadmin/frontaliere-articles',
  GITHUB_RUN_ID: '1400',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_EVENT_NAME: 'workflow_call',
  GITHUB_REF: ref,
  GITHUB_SHA: 'c'.repeat(40),
};
const receipt = 'sha256:' + 'd'.repeat(64);
const root = path.resolve(import.meta.dirname, '..');
const sourceSets = [
  ['.github/corpus-workflows', /^crawler-group-(\d\d)\.yml$/],
  ['.github/workflows', /^crawler-group-(\d\d)-logic\.yml$/],
] as const;

describe('exact station admission before group effects', () => {
  it('binds a current attempt to the one-shot broker request and requires a receipt', async () => {
    const requestAdmission = vi.fn(async () => receipt);
    const deps = { readSiteCommit: () => siteSha, requestAdmission };
    await expect(requireStationCrawlerJobAdmission(env, '01', deps)).resolves.toBe(receipt);
    expect(requestAdmission).toHaveBeenCalledWith({
      version: 1, group: '01', generation, repositoryId: 13,
      repository: env.GITHUB_REPOSITORY, runId: '1400', attempt: 1,
      ref, event: 'workflow_call', workflow, siteCodeCommit: siteSha, corpusCodeCommit: env.GITHUB_SHA,
    });
    requestAdmission.mockResolvedValueOnce('');
    await expect(requireStationCrawlerJobAdmission(env, '01', deps)).rejects.toThrow('receipt missing');
  });

  it.each([
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_RUN_ATTEMPT: '' },
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_REPOSITORY: 'labadmin/unrelated' },
    { CRAWLER_STATION_REPOSITORY_ID: '1' },
    { GITHUB_REF: 'refs/heads/main' },
    { CRAWLER_STATION_WORKFLOW_REF: workflow.replace('01.yml', '02.yml') },
    { CRAWLER_GENERATION_TOKEN: '777-1' },
    { CRAWLER_GENERATION_TOKEN: '' },
  ])('refuses drift before consulting the broker %j', async (change) => {
    const requestAdmission = vi.fn(async () => receipt);
    await expect(requireStationCrawlerJobAdmission({ ...env, ...change }, '01', {
      readSiteCommit: () => siteSha, requestAdmission,
    })).rejects.toThrow('Unadmitted station crawler job identity');
    expect(requestAdmission).not.toHaveBeenCalled();
  });

  it('keeps tokenless legacy dispatch unchanged and does not admit another group', () => {
    expect(checkCrawlerGenerationToken({ ...env, CRAWLER_GENERATION_TOKEN: '', GITHUB_RUN_ATTEMPT: '2' }))
      .toEqual({ ok: true, token: '1400-2' });
    expect(() => stationCrawlerJobIdentity(env, '02', siteSha)).toThrow();
  });
});

describe('opt-in station projection of the complete group workflows', () => {
  for (const [directory, pattern] of sourceSets) {
    it(`guards all 25 exact workflows in ${directory}`, () => {
      const files = readdirSync(path.join(root, directory)).filter((file) => pattern.test(file));
      expect(files).toHaveLength(25);
      for (const file of files) {
        const group = pattern.exec(file)![1];
        const source = readFileSync(path.join(root, directory, file), 'utf8');
        const legacy = YAML.parse(source);
        const projected = YAML.parse(projectCrawlerStationWorkflow(source, group));
        const legacyJob = legacy.jobs['crawler_group_' + group];
        const job = projected.jobs['crawler_group_' + group];
        expect(projected.on).toEqual(legacy.on);
        expect(job['runs-on']).toEqual(legacyJob['runs-on']);
        const gate = job.steps.findIndex((step: any) => step.id === 'crawler_station_admission');
        expect(gate).toBeGreaterThan(0);
        expect(job.steps[gate].env.CRAWLER_STATION_REPOSITORY_ID).toBe('13');
        expect(job.steps[gate].env.CRAWLER_STATION_WORKFLOW_REF).toBe('${{ github.workflow_ref }}');
        expect(job.steps[gate].run).toBe('node scripts/check-crawler-generation-token.mjs --station-group ' + group);
        expect(job.steps.slice(0, gate).map((step: any) => step.name)).not.toContain('Report exhausted site checkout');
        expect(JSON.stringify(job.steps.slice(0, gate))).not.toMatch(/gh issue|Cleanup stale crawler generation state/);
        for (const step of job.steps.slice(gate + 1)) {
          expect(step.if).toContain("&& steps.crawler_station_admission.outcome == 'success'");
        }
        const finalize = job.steps.find((step: any) => step.id === 'crawler-generation-finalizer');
        expect(finalize.if).toBe("(always()) && steps.crawler_station_admission.outcome == 'success'");
        expect(finalize.run).toBe(legacyJob.steps.find((step: any) => step.id === finalize.id).run);
        const upload = job.steps.find((step: any) => step.name === 'Upload crawler generation manifest (shadow)');
        const oldUpload = legacyJob.steps.find((step: any) => step.name === upload.name);
        expect(oldUpload.with.overwrite).toBe(true);
        expect(upload.with).toEqual({
          ...oldUpload.with, overwrite: false,
          name: 'crawler-group-' + group + '-terminal-${{ github.run_id }}-attempt-${{ github.run_attempt }}',
        });
        // The allowed-failure path still publishes diagnostics. A denied
        // attempt cannot run any finalizer, issue reporter or uploader.
        const custody = job.steps.find((step: any) => step.id === 'crawler_station_terminal_custody');
        expect(custody.env).toEqual(job.steps[gate].env);
        expect(job.steps.indexOf(custody)).toBe(job.steps.indexOf(finalize) + 1);
        expect(custody.if).toContain("steps.crawler-generation-finalizer.outcome == 'success'");
        expect(upload.if).toBe("(always()) && steps.crawler_station_admission.outcome == 'success' && steps.crawler_station_terminal_custody.outcome == 'success'");
        expect(job.steps.find((step: any) => step.name === 'Persist crawler generation ledger').if)
          .toContain("steps.crawler_station_terminal_custody.outcome == 'success'");
        expect(job.steps.find((step: any) => step.name === 'Persist crawler generation ledger').if)
          .toContain("steps.crawler-generation-finalizer.outcome == 'success'");
      }
    });
  }

  it('rejects unknown pre-gate operations and a disguised terminal uploader', () => {
    const source = readFileSync(path.join(root, sourceSets[0][0], 'crawler-group-01.yml'), 'utf8');
    const unknown = source.replace('      - name: Backoff 30s before checkout retry',
      '      - run: gh issue create\n      - name: Backoff 30s before checkout retry');
    expect(() => projectCrawlerStationWorkflow(unknown, '01')).toThrow('Unexpected crawler step');
    expect(() => projectCrawlerStationWorkflow(source.replace('overwrite: true', 'overwrite: false'), '01'))
      .toThrow('Station terminal artifact shape');
  });
});

it('seals exact first-attempt diagnostics and reads detached bytes by an independent pin', async () => {
  const identity = stationCrawlerJobIdentity(env, '01', siteSha);
  const manifest = createGroupTerminalManifest({
    group: '01', generationToken: generation, callerRepository: env.GITHUB_REPOSITORY,
    callerRunId: env.GITHUB_RUN_ID, callerRunAttempt: 1, waitOutcome: 'failure',
    checkedAt: new Date().toISOString(), remoteRepository: SITE_REPOSITORY,
    remoteRef: 'refs/heads/main', remoteCommit: siteSha,
    expectedCrawlerIds: ['fixture'], expectedPrimarySlices: { fixture: 'data/jobs/by-crawler/fixture.json' },
    receipts: [], remoteSliceOids: {},
  });
  const body = Buffer.from(JSON.stringify(manifest));
  const requestSeal = vi.fn(async (submission) => ({ stored: true, bodySha256: submission.bodySha256 }));
  const dependencies = { readSiteCommit: () => siteSha, readTerminal: () => body, requestSeal };
  const bodySha256 = await sealStationCrawlerJobTerminal(env, '01', dependencies);
  expect(requestSeal).toHaveBeenCalledWith({
    operation: 'seal-terminal', bodySha256, identity, bodyBase64: body.toString('base64'),
  });
  const readHeldReceipt = vi.fn(async () => body);
  await expect(readHeldStationTerminalReceipt({ identity, expectedDigest: bodySha256, readHeldReceipt }))
    .resolves.toEqual({ manifest, outcome: 'diagnostic' });
  expect(readHeldReceipt).toHaveBeenCalledWith(identity);
  await expect(readHeldStationTerminalReceipt({ identity, expectedDigest: receipt, readHeldReceipt })).rejects.toThrow('independent digest');
  await expect(readHeldStationTerminalReceipt({ identity: { ...identity, attempt: 2 }, expectedDigest: bodySha256, readHeldReceipt }))
    .rejects.toThrow('size or attempt');
  requestSeal.mockResolvedValueOnce({ stored: false, bodySha256 });
  await expect(sealStationCrawlerJobTerminal(env, '01', dependencies)).rejects.toThrow('not durably stored');
});

it('reads exactly 25 independent held receipts and rejects a duplicated or missing run', async () => {
  const message = { slotIso: new Date().toISOString(), siteCodeCommit: siteSha, corpusCodeCommit: env.GITHUB_SHA };
  const bodies = new Map();
  const groups = Object.fromEntries(GROUP_IDS.map((group, index) => {
    const runId = String(1500 + index);
    const identity = stationCrawlerJobIdentity({
      ...env, GITHUB_RUN_ID: runId, CRAWLER_STATION_WORKFLOW_REF: workflow.replace('01.yml', group + '.yml'),
    }, group, siteSha);
    const manifest = createGroupTerminalManifest({
      group, generationToken: generation, callerRepository: env.GITHUB_REPOSITORY,
      callerRunId: runId, callerRunAttempt: 1, waitOutcome: 'failure',
      checkedAt: new Date().toISOString(), remoteRepository: SITE_REPOSITORY,
      remoteRef: 'refs/heads/main', remoteCommit: siteSha,
      expectedCrawlerIds: ['fixture'], expectedPrimarySlices: { fixture: 'data/jobs/by-crawler/fixture.json' },
      receipts: [], remoteSliceOids: {},
    });
    const bytes = Buffer.from(JSON.stringify(manifest));
    bodies.set(runId, bytes);
    return [group, { identity, expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }];
  }));
  const readHeldReceipt = vi.fn(async (identity) => bodies.get(identity.runId));
  const admission = { ...message, generation, groups };
  const result = await readHeldStationCrawlerCohort({ message, admission, readHeldReceipt });
  expect(Object.keys(result).sort()).toEqual(GROUP_IDS);
  expect(readHeldReceipt).toHaveBeenCalledTimes(25);
  expect(Object.values(result).every(({ outcome }) => outcome === 'diagnostic')).toBe(true);
  const duplicate = { ...groups, '25': { ...groups['25'], identity: { ...groups['25'].identity, runId: groups['01'].identity.runId } } };
  await expect(readHeldStationCrawlerCohort({ message, admission: { ...admission, groups: duplicate }, readHeldReceipt }))
    .rejects.toThrow('duplicate station terminal group');
  delete groups['25'];
  await expect(readHeldStationCrawlerCohort({ message, admission, readHeldReceipt })).rejects.toThrow('admitted slot');
  expect(readHeldReceipt).toHaveBeenCalledTimes(25);
});

it('reads only the exact normal terminal file and refuses symlinks', () => {
  const directory = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'station-terminal-test-'));
  const identity = stationCrawlerJobIdentity(env, '01', siteSha);
  try {
    const output = path.join(directory, 'crawler-generation');
    mkdirSync(output);
    const file = path.join(output, 'crawler-group-01-terminal.json');
    const body = Buffer.from('terminal fixture bytes');
    writeFileSync(file, body);
    expect(readStationJobTerminal(directory, identity)).toEqual(body);
    rmSync(file);
    symlinkSync(path.join(directory, 'unrelated'), file);
    expect(() => readStationJobTerminal(directory, identity)).toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
