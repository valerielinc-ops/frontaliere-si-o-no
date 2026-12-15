import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { resolveEditorialMarkerOriginAdmission } from '../scripts/ci/editorial-marker-origin-admission';
import { createEditorialExclusionAttestation } from '../scripts/ci/editorial-marker-exclusion-attestation';
import { createLocalePublishProvenance, PUBLISH_CONTRACT_VERSION } from '../scripts/ci/locale-publish-provenance.mjs';
import { canonicalJson, digestDocument } from '../scripts/lib/canonical-json-digest.mjs';

const source = { id: 111, attempt: 2, sha: '1'.repeat(40) };
const publisher = { id: 222, attempt: 3, sha: '2'.repeat(40) };
const locales = ['it', 'en', 'de', 'fr'] as const;
const repository = 'valerielinc-ops/frontaliere-si-o-no';
const repositoryId = 1155425496;
const ownerId = 260919838;
const sha = (body: string | Buffer) => createHash('sha256').update(body).digest('hex');

function fixture(unexcluded?: string) {
  const buildId = String(Date.now());
  const sourceBinding = { runId: String(source.id), attempt: String(source.attempt), sha: source.sha, buildId };
  const sourcePlan = {
    allowed: true, mode: 'partial', sourceConclusion: 'success', sourceRunId: sourceBinding.runId,
    sourceSha: source.sha, buildId, healthyLocales: [], tailLocales: [...locales], staleLocales: [...locales],
    recoveryRequired: false,
  };
  const dir = mkdtempSync(join(tmpdir(), 'editorial-origin-admission-'));
  const originScopes: Record<string, object> = {};
  let cohort;
  try {
    writeFileSync(join(dir, 'build-id.txt'), buildId);
    cohort = locales.map((locale, index) => {
      const provenance = createLocalePublishProvenance({
        locale, sourceRunId: sourceBinding.runId, sourceSha: source.sha, deployBuildId: buildId,
        artifactRunId: sourceBinding.runId, distDir: dir, runnerTemp: dir,
        publishContractVersion: PUBLISH_CONTRACT_VERSION,
        outcomes: { build: 'success', validate: 'success', sourceArtifact: 'success' },
      });
      const artifact = { id: 100 + index, name: provenance.artifactName, digest: `sha256:${sha(locale)}` };
      const provenanceArtifact = {
        id: 200 + index, name: `locale-publish-provenance-${locale}-111`, digest: `sha256:${sha(`proof-${locale}`)}`,
      };
      originScopes[locale] = { locale, buildTimeExcluded: true, jobId: 300 + index, provenanceArtifact,
        matchedEnvironmentSha256: sha(`BUILD_LOCALE=${locale}\nBUILD_STAGED_PHASE=ssg\nARTICOLISVIZZERA_BUILD_EMIT_SKIP=true\n`) };
      const inputs = { provenance, artifact, provenanceArtifact };
      return { ...inputs, attestation: createEditorialExclusionAttestation({
        ...sourceBinding, locale, excluded: locale !== unexcluded,
      }, inputs) };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const attemptProof = {
    publisher: { ...publisher }, source: { ...source }, jobId: 404, step: 'Register and probe cross-locale fan-out decisions',
    matchedEnvironmentSha256: sha(`SOURCE_RUN_ID=${source.id}\nSOURCE_RUN_ATTEMPT=${source.attempt}\nSOURCE_SHA=${source.sha}\n`),
  };
  const report = {
    status: 'held', releaseAuthorized: false, publisherSourceAttemptProof: attemptProof, source, publisher,
    sourcePlan, buildId, planSha256: digestDocument(sourcePlan).slice(7),
    sourcePlanRawSha256: sha(JSON.stringify(sourcePlan)), liveCdnMatches: true,
    scopes: originScopes, githubJobs: { validation: 401, resolver: 402, cdn: 403 },
    cdnSnapshot: { buildId, observedAt: Math.floor(Date.now() / 1000) },
  };
  const metadata = (selection: typeof source) => ({
    id: selection.id, run_attempt: selection.attempt, head_sha: selection.sha, head_branch: 'main',
    event: 'workflow_dispatch', status: 'completed', conclusion: 'success',
    workflow_id: selection === source ? 233284293 : 300318685,
    path: selection === source ? '.github/workflows/deploy.yml' : '.github/workflows/deploy-publish.yml',
    repository: { id: repositoryId, full_name: repository, owner: { id: ownerId } },
    head_repository: { id: repositoryId },
  });
  const records = { source: metadata(source), publisher: metadata(publisher) };
  const readers = {
    collect: vi.fn(async () => report),
    retrieve: vi.fn(async () => cohort),
    readRun: vi.fn(async (id: number) => id === source.id ? records.source : records.publisher),
    readCdn: vi.fn(async () => ({ buildId, observedAt: Math.floor(Date.now() / 1000) })),
  };
  return { report, records, readers, cohort, sourceBinding };
}

test('joins exact invocation and four independently resolved artifacts before binding the local CAS receipt', async () => {
  const { readers, sourceBinding } = fixture();
  const result = await resolveEditorialMarkerOriginAdmission({ source, publisher }, readers);
  expect(readers.retrieve).toHaveBeenCalledWith({ repository, source: sourceBinding });
  expect(readers.readRun.mock.calls).toEqual([[source.id], [publisher.id]]);
  expect(result).toMatchObject({ sourcePlanRunAttempt: '2', releaseAuthorized: false,
    origin: { sourceRunId: 111, sourceAttempt: 2, publisherRunId: 222, publisherAttempt: 3,
      buildId: sourceBinding.buildId, locales: { it: true, en: true, de: true, fr: true } } });

  const target = { provider: 'forgejo', ref: 'refs/heads/main', repoId: 4,
    path: 'editorial/frontaliere-articolisvizzera-it', remote: 'ssh://git@example.invalid/itz', deployKeySha256: '4'.repeat(64) };
  const nativeBytes = Buffer.from(canonicalJson({
    locale: 'it', repoId: target.repoId, path: target.path, remote: target.remote, deployKeySha256: target.deployKeySha256,
    source: source.sha, buildId: sourceBinding.buildId, before: '3'.repeat(40), after: '4'.repeat(40),
    beforeSource: '5'.repeat(40), changed: ['.shard-source'], releaseAuthorized: false,
  }));
  const transaction = { ...result.origin, ...target, locale: 'it', nativeReceiptSha256: sha(nativeBytes) };
  const input = { target, transaction, nativeBytes, locale: 'it', phase: 'publisher' as const, issuedAt: 1000, expiresAt: 1050 };
  expect(result.bindNativeReceipt(input).payload).toMatchObject({ originAdmissionSha256: result.origin.originAdmissionSha256 });
  expect(() => result.bindNativeReceipt({ ...input, transaction: { ...transaction, publisherAttempt: 1 } }))
    .toThrow(/does not match the admitted marker handoff/);
});

test('fails before artifact retrieval if the collector cannot prove exact invocation or plan bytes', async () => {
  for (const mutate of [
    ({ report }: ReturnType<typeof fixture>) => { Reflect.deleteProperty(report, 'publisherSourceAttemptProof'); },
    ({ report }: ReturnType<typeof fixture>) => { report.publisherSourceAttemptProof.source.attempt -= 1; },
    ({ report }: ReturnType<typeof fixture>) => { report.publisherSourceAttemptProof.publisher.attempt += 1; },
    ({ report }: ReturnType<typeof fixture>) => { report.publisherSourceAttemptProof.step = 'Unrelated successful step'; },
    ({ report }: ReturnType<typeof fixture>) => { report.sourcePlan.sourceSha = 'f'.repeat(40); },
    ({ report }: ReturnType<typeof fixture>) => { report.sourcePlanRawSha256 = '0'.repeat(64); },
  ]) {
    const state = fixture();
    mutate(state);
    await expect(resolveEditorialMarkerOriginAdmission({ source, publisher }, state.readers)).rejects.toThrow();
    expect(state.readers.retrieve).not.toHaveBeenCalled();
  }
});

test('rejects source artifact skew, absent locale, unexcluded locale and a superseded or foreign invocation', async () => {
  for (const mutate of [
    ({ cohort }: ReturnType<typeof fixture>) => { cohort.pop(); },
    ({ report }: ReturnType<typeof fixture>) => { report.scopes.it = { locale: 'de' }; },
    ({ records }: ReturnType<typeof fixture>) => { records.publisher.repository.owner.id += 1; },
    ({ records }: ReturnType<typeof fixture>) => { records.source.run_attempt += 1; },
    ({ records }: ReturnType<typeof fixture>) => { records.publisher.workflow_id = 233284293; },
    ({ report }: ReturnType<typeof fixture>) => { report.cdnSnapshot.observedAt -= 31; },
  ]) {
    const state = fixture();
    mutate(state);
    await expect(resolveEditorialMarkerOriginAdmission({ source, publisher }, state.readers)).rejects.toThrow();
  }
  await expect(resolveEditorialMarkerOriginAdmission({ source, publisher }, fixture('de').readers))
    .rejects.toThrow(/source exclusion is incomplete/);
});


test('re-reads current CDN after proof retrieval and fails if generation changes or the late observation is stale', async () => {
  for (const mutate of [
    ({ readers }: ReturnType<typeof fixture>) => { readers.readCdn.mockResolvedValue({ buildId: '0'.repeat(13), observedAt: Math.floor(Date.now() / 1000) }); },
    ({ readers, sourceBinding }: ReturnType<typeof fixture>) => { readers.readCdn.mockResolvedValue({
      buildId: sourceBinding.buildId, observedAt: Math.floor(Date.now() / 1000) - 31,
    }); },
    ({ readers, report, sourceBinding }: ReturnType<typeof fixture>) => { readers.readCdn.mockResolvedValue({
      buildId: sourceBinding.buildId, observedAt: report.cdnSnapshot.observedAt - 1,
    }); },
  ]) {
    const state = fixture();
    mutate(state);
    await expect(resolveEditorialMarkerOriginAdmission({ source, publisher }, state.readers)).rejects.toThrow(/CDN generation observation/);
    expect(state.readers.readCdn).toHaveBeenCalledOnce();
    expect(state.readers.retrieve.mock.invocationCallOrder[0]).toBeLessThan(state.readers.readCdn.mock.invocationCallOrder[0]);
  }
  const early = fixture();
  early.report.cdnSnapshot.observedAt -= 31;
  await expect(resolveEditorialMarkerOriginAdmission({ source, publisher }, early.readers)).rejects.toThrow(/CDN generation observation/);
  expect(early.readers.retrieve).not.toHaveBeenCalled();
  expect(early.readers.readCdn).not.toHaveBeenCalled();
});
