import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { jobCanonV2ShardKey } from '../infra/cloudflare-worker/locale-router.js';
import { prepareJobCanonVacancyPlan } from '../scripts/ci/prepare-job-canon-vacancy-plan.mjs';
import { isNativeBatchArtifactName } from '../scripts/lib/job-canon-vacancy-final-projection.mjs';
import { admitNativeVacancyInputs } from '../scripts/lib/job-canon-vacancy-native-inputs.mjs';
import { writeVacancySourceScope } from '../scripts/lib/job-canon-vacancy-source-scope.mjs';

const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const json = (value: unknown) => Buffer.from(JSON.stringify(value));

it('accepts only canonical or exact run-attempt retry shard batch names', () => {
  expect(isNativeBatchArtifactName('shard-batch-2-dist-fr-202-retry-3', 2, 'fr', '202')).toBe(true);
  expect(isNativeBatchArtifactName('shard-batch-2-dist-fr-202', 2, 'fr', '202')).toBe(true);
  expect(isNativeBatchArtifactName('shard-batch-2-dist-fr-202-retry-0', 2, 'fr', '202')).toBe(false);
  expect(isNativeBatchArtifactName('shard-batch-3-dist-fr-202-retry-3', 2, 'fr', '202')).toBe(false);
  expect(isNativeBatchArtifactName('shard-batch-2-dist-it-202-retry-3', 2, 'fr', '202')).toBe(false);
});

it('carries only exact producer rows through the source plan and complete late native input', async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'native-vacancy-inputs-'));
  try {
    const sourcePath = '/cerca-lavoro-sciaffusa/previous-vacancy/';
    const destination = '/cerca-lavoro-sciaffusa/current-vacancy/';
    const ownerId = 'fixture-ats-owner';
    const sourceRun = {
      sourceRunId: '101', sourceRunAttempt: '2', sourceCommit: 'a'.repeat(40), generation: String(Date.now()),
    };
    const publisher = {
      ...sourceRun, publisherRunId: '202', publisherRunAttempt: '3', publisherSha: 'b'.repeat(40),
    };
    const payload = { destination, ownerId, proof: 'shard-v1' };
    const shard = json({ 'previous-vacancy': { exactVacancyRedirects: { [sourcePath]: payload } } });
    const bucket = jobCanonV2ShardKey('previous-vacancy') + '.json';
    const manifestRaw = json({ v2: { files: { [bucket]: { bytes: shard.length, sha256: hash(shard) } } } });
    const output = path.join(scratch, 'scope-file.json');
    expect(writeVacancySourceScope({ output, rows: [], manifestBytes: manifestRaw, ...sourceRun })).toBe(false);
    expect(existsSync(output)).toBe(false);
    expect(writeVacancySourceScope({
      output, rows: [{ source: sourcePath, ...payload }], manifestBytes: manifestRaw, ...sourceRun,
    })).toBe(true);
    const source = JSON.parse(readFileSync(output, 'utf8'));
    expect(source.claims).toEqual([{ source: sourcePath, ...payload }]);
    const repo = 'fixture-owner/frontaliere-sciaffusa-it';
    const reads: string[] = [];
    const args = {
      source, publisher, stock: {
        slugs: { sciaffusa: { it: 'cerca-lavoro-sciaffusa' } },
        owners: { sciaffusa: 'fixture-owner' }, siteOwners: {},
      },
      readRepository: async (name: string) => {
        expect(name).toBe(repo);
        return { id: 456, full_name: repo, default_branch: 'main' };
      },
      release: {
        manifestRaw, readBucket: async (name: string) => {
          reads.push(name);
          expect(name).toBe(bucket);
          return shard;
        },
      },
    };
    const plan = await prepareJobCanonVacancyPlan(args);
    expect(reads).toEqual([bucket]);
    expect(JSON.parse(plan.scopeBytes.toString()).targets).toEqual([
      { target: destination, ownerId, sources: [sourcePath] },
    ]);
    await expect(prepareJobCanonVacancyPlan({ ...args, publisher: { ...publisher, sourceRunAttempt: '1' } }))
      .rejects.toThrow('Unverified exact vacancy source scope');
    await expect(prepareJobCanonVacancyPlan({ ...args, source: { ...source, manifestSha256: '0'.repeat(64) } }))
      .rejects.toThrow('manifest pin mismatch');

    const sourceIdentity = { ...publisher, scopeSha256: hash(plan.scopeBytes), section: 'sciaffusa', locale: 'it' };
    const target = { target: destination, ownerId, sources: [sourcePath], bodySha256: 'c'.repeat(64), physical: destination };
    const receipt = {
      ...sourceIdentity, kind: 'job-canon-vacancy-section-post-push-v1',
      repository: repo, prefix: 'cerca-lavoro-sciaffusa', targets: [target],
    };
    const custody = { receipt, sha256: hash(json(receipt)) };
    const witness = {
      ...sourceIdentity, kind: 'job-canon-vacancy-native-pack-witness-v1', custodySha256: custody.sha256,
      evidence: [{ ...target, member: destination.slice(1) + 'index.html' }],
    };
    const accepted = {
      sectionLocale: 'sciaffusa-it', custodyRaw: json(custody), witnessRaw: json(witness),
      transportArtifactId: '789', transportSha256: 'd'.repeat(64),
    };
    const late = { planSha256: plan.planSha256, planBytes: plan.admissionBytes, scopeBytes: plan.scopeBytes, publisher };
    const input = admitNativeVacancyInputs({ ...late, evidence: [accepted] });
    expect(input.sections[0].custodyBase64).toBe(accepted.custodyRaw.toString('base64'));
    expect(input.sections[0].packWitnessBase64).toBe(accepted.witnessRaw.toString('base64'));
    expect(() => admitNativeVacancyInputs({ ...late, evidence: [] })).toThrow('every selected section');
    const wrong = { ...accepted, witnessRaw: json({
      ...witness, evidence: [{ ...witness.evidence[0], sources: ['/cerca-lavoro-sciaffusa/unselected-vacancy/'] }],
    }) };
    expect(() => admitNativeVacancyInputs({ ...late, evidence: [wrong] }))
      .toThrow('differs from the admitted exact source');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
