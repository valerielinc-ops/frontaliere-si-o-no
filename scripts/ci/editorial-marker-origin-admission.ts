import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { digestDocument } from '../lib/canonical-json-digest.mjs';
import { bindNativeEditorialReceipt } from '../lib/editorial-marker-native-receipt.mjs';
import { collectEditorialMarkerAdmission, readEditorialCdnBuild } from './collect-editorial-marker-admission.mjs';
import { retrieveEditorialExclusionArtifacts } from './editorial-marker-exclusion-artifacts.ts';
import { verifyEditorialExclusionCohort } from './editorial-marker-exclusion-attestation.ts';
import { LOCALES } from './locale-publish-provenance.mjs';

const repository = 'valerielinc-ops/frontaliere-si-o-no';
const repositoryId = 1155425496;
const ownerId = 260919838;
const workflows = {
  source: { id: 233284293, path: '.github/workflows/deploy.yml', events: ['push', 'workflow_dispatch'] },
  publisher: { id: 300318685, path: '.github/workflows/deploy-publish.yml', events: ['workflow_dispatch'] },
} as const;
const attemptConsumerStep = 'Register and probe cross-locale fan-out decisions';
const execute = promisify(execFile);

type Run = { id: number; attempt: number; sha: string };
type Selection = { source: Run; publisher: Run };
type Cohort = Parameters<typeof verifyEditorialExclusionCohort>[0];
type NativeReceiptInput = {
  target: object; transaction: object; nativeBytes: Buffer;
  locale: string; phase: 'publisher' | 'pages'; issuedAt: number; expiresAt: number;
};
type Readers = {
  collect?: (selection: Selection) => Promise<unknown>;
  retrieve?: typeof retrieveEditorialExclusionArtifacts;
  readRun?: (id: number) => Promise<unknown>;
  readCdn?: () => Promise<unknown>;
};

function requireProof(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

function record(value: unknown): Record<string, unknown> {
  requireProof(value !== null && typeof value === 'object' && !Array.isArray(value), 'Missing editorial origin evidence object');
  return value as Record<string, unknown>;
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function hash(value: unknown, size: number): value is string {
  return typeof value === 'string' && value.length === size && /^[a-f0-9]+$/u.test(value);
}

function sameRun(value: unknown, expected: Run): boolean {
  const run = record(value);
  return run.id === expected.id && run.attempt === expected.attempt && run.sha === expected.sha;
}

async function currentGitHubRun(id: number): Promise<unknown> {
  try {
    const { stdout } = await execute('gh', ['api', '--hostname', 'github.com', '--method', 'GET',
      `repos/${repository}/actions/runs/${id}`], { maxBuffer: 1024 * 1024, timeout: 30_000 });
    return JSON.parse(stdout);
  } catch {
    throw new Error('Authenticated editorial origin run read failed');
  }
}

function verifyCurrentRun(value: unknown, selection: Run, role: keyof typeof workflows): void {
  const run = record(value);
  const repo = record(run.repository);
  const headRepo = record(run.head_repository);
  const workflow = workflows[role];
  requireProof(run.id === selection.id && run.run_attempt === selection.attempt && run.head_sha === selection.sha
    && run.workflow_id === workflow.id && run.path === workflow.path && run.head_branch === 'main'
    && workflow.events.some((event) => event === run.event)
    && repo.full_name === repository && repo.id === repositoryId && record(repo.owner).id === ownerId
    && headRepo.id === repositoryId && (role !== 'source' || (run.status === 'completed' && run.conclusion === 'success')),
  'Editorial origin run was superseded or belongs to a different workflow or repository');
}

function requireInvocationProof(report: Record<string, unknown>, selection: Selection) {
  const {
    source, publisher,
  } = selection;
  requireProof(report.publisherSourceAttemptProof, 'Missing exact publisher-consumed source attempt proof');
  const proof = record(report.publisherSourceAttemptProof);
  const sha256 = createHash('sha256').update(
    `SOURCE_RUN_ID=${source.id}\nSOURCE_RUN_ATTEMPT=${source.attempt}\nSOURCE_SHA=${source.sha}\n`,
  ).digest('hex');
  requireProof(sameRun(proof.publisher, publisher) && sameRun(proof.source, source) && positive(proof.jobId)
    && proof.step === attemptConsumerStep && proof.matchedEnvironmentSha256 === sha256,
  'Editorial publisher invocation did not consume the selected source attempt');
  return { jobId: proof.jobId, step: attemptConsumerStep, matchedEnvironmentSha256: sha256 };
}

function verifyCdnSnapshot(value: unknown, buildId: string): number {
  const snapshot = record(value);
  const now = Math.floor(Date.now() / 1000);
  requireProof(snapshot.buildId === buildId && positive(snapshot.observedAt)
    && snapshot.observedAt <= now && now - snapshot.observedAt <= 30,
  'Editorial CDN generation observation is stale or inconsistent');
  return snapshot.observedAt;
}

/** Read-only source admission. The local writer still requires its independent
 * generation fence, exact target and own transaction admission. */
export async function resolveEditorialMarkerOriginAdmission(
  { source, publisher }: Selection,
  { collect = collectEditorialMarkerAdmission, retrieve = retrieveEditorialExclusionArtifacts,
    readRun = currentGitHubRun, readCdn = readEditorialCdnBuild }: Readers = {},
) {
  requireProof([source, publisher].every((run) => positive(run?.id) && positive(run?.attempt) && hash(run?.sha, 40))
    && source.id !== publisher.id, 'Invalid editorial origin invocation');
  const identity = ({ id, attempt, sha }: Run): Run => Object.freeze({ id, attempt, sha });
  const selection = Object.freeze({ source: identity(source), publisher: identity(publisher) });
  const report = record(await collect(selection));
  requireProof(report.status === 'held' && report.releaseAuthorized === false
    && sameRun(report.source, selection.source) && sameRun(report.publisher, selection.publisher),
  'Editorial collector returned a different invocation');
  const invocation = requireInvocationProof(report, selection);
  const plan = record(report.sourcePlan);
  requireProof(hash(report.planSha256, 64) && digestDocument(plan).slice(7) === report.planSha256
    && hash(report.sourcePlanRawSha256, 64)
    && createHash('sha256').update(JSON.stringify(plan)).digest('hex') === report.sourcePlanRawSha256
    && typeof report.buildId === 'string' && report.buildId.length === 13 && /^[0-9]{13}$/u.test(report.buildId),
  'Editorial resolver plan or digest differs from collector evidence');
  const sourceBinding = { runId: String(selection.source.id), attempt: String(selection.source.attempt),
    sha: selection.source.sha, buildId: report.buildId };
  requireProof(report.liveCdnMatches === true, 'Editorial collector could not confirm CDN generation');
  const firstObservation = verifyCdnSnapshot(report.cdnSnapshot, sourceBinding.buildId);
  const locales = await retrieve({ repository, source: sourceBinding });
  const sourcePlan = plan as Cohort['sourcePlan'];
  requireProof(plan.mode === 'partial' && Array.isArray(plan.healthyLocales) && plan.healthyLocales.length === 0
    && Array.isArray(plan.staleLocales) && plan.staleLocales.length === LOCALES.length
    && LOCALES.every((locale) => (plan.staleLocales as unknown[]).includes(locale))
    && plan.recoveryRequired === false, 'Editorial resolver did not admit the full deferred locale cohort');
  const cohort = verifyEditorialExclusionCohort({
    source: sourceBinding, sourcePlan, sourceRunAttempt: String(selection.source.attempt), locales,
  });
  requireProof(cohort.excludedLocales.length === LOCALES.length, 'Editorial source exclusion is incomplete');
  const scopes = record(report.scopes);
  requireProof(Object.keys(scopes).length === LOCALES.length, 'Unexpected editorial collector scope population');
  const scopeJobs = new Set<number>();
  for (const entry of locales) {
    const locale = entry.provenance.locale;
    const scope = record(scopes[locale]);
    const artifact = record(scope.provenanceArtifact);
    const expectedEnvironment = createHash('sha256').update(
      `BUILD_LOCALE=${locale}\nBUILD_STAGED_PHASE=ssg\nARTICOLISVIZZERA_BUILD_EMIT_SKIP=true\n`,
    ).digest('hex');
    requireProof(scope.locale === locale && positive(scope.jobId) && !scopeJobs.has(scope.jobId)
      && scope.buildTimeExcluded === true && scope.matchedEnvironmentSha256 === expectedEnvironment
      && artifact.id === entry.provenanceArtifact.id && artifact.digest === entry.provenanceArtifact.digest,
    'Editorial sidecar does not match the collector source job or artifact');
    scopeJobs.add(scope.jobId);
  }
  const jobs = record(report.githubJobs);
  const publisherJobs = [jobs.validation, jobs.resolver, jobs.cdn, invocation.jobId];
  requireProof(publisherJobs.every((id) => positive(id) && !scopeJobs.has(id))
    && new Set(publisherJobs).size === publisherJobs.length, 'Editorial publisher jobs overlap or are missing');
  await Promise.all((['source', 'publisher'] as const).map(async (role) =>
    verifyCurrentRun(await readRun(selection[role].id), selection[role], role)));
  const finalObservation = verifyCdnSnapshot(await readCdn(), sourceBinding.buildId);
  requireProof(finalObservation >= firstObservation, 'Editorial CDN generation observation went backwards');

  const originAdmissionSha256 = digestDocument({
    kind: 'editorial-marker-origin-admission-v1', repository, repositoryId, ownerId, selection,
    buildId: sourceBinding.buildId, planSha256: report.planSha256, sourcePlanRawSha256: report.sourcePlanRawSha256,
    publisherInvocation: invocation,
    jobs: { validation: jobs.validation, resolver: jobs.resolver, cdn: jobs.cdn },
    scopes, cohortSha256: cohort.evidenceSha256,
  }).slice(7) as string;
  const origin = Object.freeze({
    originAdmissionSha256, sourceRunId: selection.source.id, sourceAttempt: selection.source.attempt,
    sourceSha: selection.source.sha, publisherRunId: selection.publisher.id, publisherAttempt: selection.publisher.attempt,
    publisherSha: selection.publisher.sha, buildId: sourceBinding.buildId,
    locales: Object.freeze(Object.fromEntries(cohort.excludedLocales.map((locale) => [locale, true as const]))),
  });
  return Object.freeze({ origin, sourcePlan, sourcePlanRunAttempt: sourceBinding.attempt,
    cohortSha256: cohort.evidenceSha256, releaseAuthorized: false as const,
    bindNativeReceipt: (inputs: NativeReceiptInput) =>
      bindNativeEditorialReceipt({ ...inputs, admission: origin }),
  });
}
