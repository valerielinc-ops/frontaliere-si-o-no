import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { expect, test } from 'vitest';
import {
  captureEditorialBuildScope, createEditorialExclusionAttestation, selectEditorialArtifactUpload, verifyEditorialExclusionCohort,
} from '../scripts/ci/editorial-marker-exclusion-attestation';
import { createLocalePublishProvenance, PUBLISH_CONTRACT_VERSION, validateLocaleSourceProvenance } from '../scripts/ci/locale-publish-provenance.mjs';

const source = { runId: '123', attempt: '2', sha: 'a'.repeat(40), buildId: String(Date.now()) };
const languages = ['it', 'en', 'de', 'fr'] as const;
const sourcePlan = {
  allowed: true, sourceConclusion: 'success', sourceRunId: source.runId, sourceSha: source.sha,
  buildId: source.buildId, tailLocales: [...languages],
};

function buildEnv(locale: string, flag: string | undefined = 'true') {
  return {
    GITHUB_RUN_ID: source.runId, GITHUB_RUN_ATTEMPT: source.attempt,
    GITHUB_SHA: source.sha, DEPLOY_BUILD_ID: source.buildId,
    BUILD_LOCALE: locale, BUILD_STAGED_PHASE: 'ssg', ARTICOLISVIZZERA_BUILD_EMIT_SKIP: flag,
  };
}

function fixture(included?: string) {
  const distDir = mkdtempSync(join(tmpdir(), 'editorial-marker-attestation-'));
  try {
    writeFileSync(join(distDir, 'build-id.txt'), source.buildId);
    const locales = languages.map((locale, index) => {
      const manifest = createLocalePublishProvenance({
        locale, sourceRunId: source.runId, sourceSha: source.sha, deployBuildId: source.buildId,
        artifactRunId: source.runId, distDir, runnerTemp: distDir, publishContractVersion: PUBLISH_CONTRACT_VERSION,
        outcomes: { build: 'success', validate: 'success', sourceArtifact: 'success' },
      });
      const artifact = { id: 100 + index, name: manifest.artifactName, digest: `sha256:${String(index).repeat(64)}` };
      const provenanceArtifact = {
        id: 200 + index, name: `locale-publish-provenance-${locale}-${source.runId}`, digest: `sha256:${'a'.repeat(64)}`,
      };
      const build = captureEditorialBuildScope(buildEnv(locale, locale === included ? 'false' : 'true'));
      const provenance = { ...manifest };
      const inputs = { provenance, artifact, provenanceArtifact };
      return { ...inputs, attestation: createEditorialExclusionAttestation(build, inputs) };
    });
    return { source, sourceRunAttempt: '2', sourcePlan, locales };
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
}

test('projects independently authenticated source-ready sidecars in canonical four-locale order', () => {
  const input = fixture();
  const baseline = verifyEditorialExclusionCohort(input);
  expect(baseline.excludedLocales).toEqual(languages);
  expect(verifyEditorialExclusionCohort({ ...input, locales: [...input.locales].reverse() })).toEqual(baseline);
  expect(baseline.evidenceSha256).toMatch(/^[0-9a-f]{64}$/);
});

test('a captured false flag never authorizes a marker and unknown or later env cannot produce scope', () => {
  expect(verifyEditorialExclusionCohort(fixture('fr')).excludedLocales).toEqual(['it', 'en', 'de']);
  for (const flag of ['', 'TRUE', 'false\n', ' true', 'skip']) {
    expect(() => captureEditorialBuildScope(buildEnv('it', flag))).toThrow(/SSG exclusion/);
  }
  const { ARTICOLISVIZZERA_BUILD_EMIT_SKIP: _absent, ...current } = buildEnv('it');
  expect(() => captureEditorialBuildScope(current)).toThrow(/SSG exclusion/);
  expect(() => captureEditorialBuildScope({ ...buildEnv('it'), BUILD_STAGED_PHASE: 'bundle' })).toThrow(/SSG exclusion/);
  expect(() => captureEditorialBuildScope({ ...buildEnv('it'), GITHUB_RUN_ATTEMPT: '02' })).toThrow(/source binding/);
});

test('legacy provenance remains source-ready but missing sidecars cannot authorize Forgejo', () => {
  const input = fixture();
  expect(input.locales.every(({ provenance }) => validateLocaleSourceProvenance(provenance).valid)).toBe(true);
  const legacy = input.locales.map(({ attestation: _missing, ...inputs }) => inputs);
  expect(() => verifyEditorialExclusionCohort({ ...input, locales: legacy })).toThrow(/Missing or ambiguous editorial exclusion/);
});

test('rejects rerun skew, an unrelated resolver snapshot, mixed locale and duplicate artifact identity', () => {
  const input = fixture();
  expect(() => verifyEditorialExclusionCohort({ ...input, sourceRunAttempt: '1' })).toThrow(/exact admitted source attempt/);
  expect(() => verifyEditorialExclusionCohort({ ...input, sourcePlan: { ...sourcePlan, tailLocales: ['it', 'it', 'de', 'fr'] } }))
    .toThrow(/exact admitted source attempt/);
  const [it, en, de, fr] = input.locales;
  const altered = { ...it, attestation: { ...it.attestation, build: { ...it.attestation.build, attempt: '1' } } };
  expect(() => verifyEditorialExclusionCohort({ ...input, locales: [altered, en, de, fr] })).toThrow(/different source generation/);
  expect(() => verifyEditorialExclusionCohort({ ...input, locales: [it, it, de, fr] })).toThrow(/Missing or ambiguous/);
  const duplicateArtifact = { ...en.artifact, id: it.artifact.id };
  expect(() => verifyEditorialExclusionCohort({
    ...input, locales: [it, { ...en, artifact: duplicateArtifact,
      attestation: createEditorialExclusionAttestation(en.attestation.build, { ...en, artifact: duplicateArtifact }),
    }, de, fr],
  })).toThrow(/artifacts overlap/);
});

test('requires complete source artifacts and refuses tampered provenance or archive digest', () => {
  const input = fixture();
  const [it, ...rest] = input.locales;
  const incomplete = { ...it.provenance, outcomes: { ...it.provenance.outcomes, sourceArtifact: 'failure' } };
  expect(() => createEditorialExclusionAttestation(it.attestation.build, { ...it, provenance: incomplete }))
    .toThrow(/did not succeed/);
  expect(() => verifyEditorialExclusionCohort({
    ...input, locales: [{ ...it, artifact: { ...it.artifact, digest: `sha256:${'f'.repeat(64)}` } }, ...rest],
  })).toThrow(/contradicts its source artifacts/);
});

test('selects matching ID and digest only from the one successful primary or retry upload', () => {
  const rawDigest = 'e'.repeat(64);
  const good = { outcome: 'success', outputs: { 'artifact-id': '10', 'artifact-digest': rawDigest } };
  expect(selectEditorialArtifactUpload('artifact', good, null)).toEqual({
    name: 'artifact', id: 10, digest: `sha256:${rawDigest}`,
  });
  expect(selectEditorialArtifactUpload('artifact', { outcome: 'failure', outputs: { 'artifact-id': '20' } }, good))
    .toEqual({ name: 'artifact', id: 10, digest: `sha256:${rawDigest}` });
  expect(() => selectEditorialArtifactUpload('artifact', { ...good, outputs: { 'artifact-id': '10' } }, {
    outcome: 'failure', outputs: { 'artifact-digest': rawDigest },
  })).toThrow(/missing exact artifact outputs/);
  expect(() => selectEditorialArtifactUpload('artifact', good, good)).toThrow(/one successful/);
  expect(() => selectEditorialArtifactUpload('artifact', {
    ...good, outputs: { ...good.outputs, 'artifact-id': '01' },
  }, null)).toThrow(/missing exact artifact outputs/);
});

test('independently binds the selected attempt-less provenance upload', () => {
  const good = fixture();
  const [it, ...rest] = good.locales;
  expect(() => verifyEditorialExclusionCohort({
    ...good, locales: [{ ...it, provenanceArtifact: { ...it.provenanceArtifact, id: 999 } }, ...rest],
  })).toThrow(/contradicts its source artifacts/);
});

test('the source workflow captures only after successful SSG and uploads exactly one attempt-scoped sidecar', () => {
  type Step = {
    id?: string; run?: string; if?: string; 'continue-on-error'?: boolean; with?: Record<string, string | boolean>;
  };
  const workflow = parse(readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8'));
  const steps: Step[] = workflow.jobs['build-locale'].steps;
  const build = steps.find(({ id }) => id === 'build_step');
  expect(build?.run).toMatch(/npm run build:ci[^]*build_exit="\$\{PIPESTATUS\[0\]\}"[^]*if \[ "\$build_exit" -eq 0 \] &&[^]*write-editorial-marker-exclusion.mjs capture/);
  const provenance = steps.find(({ id }) => id === 'write-locale-provenance');
  expect(provenance?.run).toContain('source_artifact_ready=true');
  const writerIndex = steps.findIndex(({ id }) => id === 'write-editorial-marker-exclusion');
  expect(writerIndex).toBeGreaterThan(steps.findIndex(({ id }) => id === 'upload-locale-publish-provenance-retry'));
  expect(steps[writerIndex].if).toContain("steps.write-locale-provenance.outputs.source_artifact_ready == 'true'");
  expect(steps[writerIndex].if).toContain("steps.build_step.outcome == 'success'");
  expect(steps[writerIndex].if).toContain("steps.validate-locale-shard.outcome == 'success'");
  expect(steps[writerIndex].if).toContain("steps.build_step.outputs.editorial_scope_captured == 'true'");
  expect(steps[writerIndex]['continue-on-error']).toBe(true);
  expect(steps[writerIndex].run).toContain('write-editorial-marker-exclusion.mjs attest');
  expect(steps[writerIndex + 1]).toMatchObject({
    'continue-on-error': true,
    if: "(!cancelled() && steps.write-editorial-marker-exclusion.outcome == 'success')",
    with: {
      name: 'editorial-marker-exclusion-\${{ matrix.locale }}-\${{ github.run_id }}-\${{ github.run_attempt }}',
      'if-no-files-found': 'error', overwrite: false,
    },
  });
  expect(steps[writerIndex + 2]).toMatchObject({
    id: 'upload-editorial-marker-exclusion-retry',
    'continue-on-error': true,
    if: "(!cancelled() && steps.write-editorial-marker-exclusion.outcome == 'success') && steps.upload-editorial-marker-exclusion.outcome == 'failure'",
    with: steps[writerIndex + 1].with,
  });
});

test('source CLI captures and writes attempt evidence from exact successful archive steps', () => {
  const temp = mkdtempSync(join(tmpdir(), 'editorial-marker-source-wiring-'));
  try {
    const [it] = fixture().locales;
    const script = fileURLToPath(new URL('../scripts/ci/write-editorial-marker-exclusion.mjs', import.meta.url));
    const step = (id: number, digest: string) => JSON.stringify({
      outcome: 'success', outputs: { 'artifact-id': String(id), 'artifact-digest': digest },
    });
    const env = {
      ...process.env, ...buildEnv('it'),
      RUNNER_TEMP: temp,
      EDITORIAL_IT_SOURCE_UPLOAD: 'null',
      EDITORIAL_IT_SOURCE_UPLOAD_RETRY: step(it.artifact.id, it.artifact.digest.slice(7)),
      EDITORIAL_PROVENANCE_UPLOAD: step(it.provenanceArtifact.id, it.provenanceArtifact.digest),
      EDITORIAL_PROVENANCE_UPLOAD_RETRY: 'null',
    };
    const invoke = (mode: string, change: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, ['--experimental-strip-types', script, mode], { env: { ...env, ...change }, encoding: 'utf8' });
    expect(invoke('capture').status).toBe(0);
    mkdirSync(join(temp, 'locale-publish-provenance'));
    writeFileSync(join(temp, 'locale-publish-provenance', 'it.json'), JSON.stringify(it.provenance));
    expect(invoke('attest', { GITHUB_RUN_ATTEMPT: '3' }).stderr).toContain('different job scope');
    expect(invoke('attest', { EDITORIAL_IT_SOURCE_UPLOAD_RETRY: 'null' }).stderr).toContain('one successful');
    expect(invoke('attest', { ARTICOLISVIZZERA_BUILD_EMIT_SKIP: 'false' }).status).toBe(0);
    expect(JSON.parse(readFileSync(join(temp, 'editorial-marker-exclusion.json'), 'utf8'))).toEqual(it.attestation);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('failure to capture additive scope preserves the legacy SSG exit and emits no Forgejo proof flag', () => {
  const temp = mkdtempSync(join(tmpdir(), 'editorial-marker-build-outcome-'));
  try {
    const workflow = parse(readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8'));
    const build = workflow.jobs['build-locale'].steps.find(({ id }: { id: string }) => id === 'build_step').run as string;
    const branch = build.slice(build.indexOf('if [ "$build_exit" -eq 0 ] &&'));
    expect(branch).toContain("editorial_scope_captured=true");
    const output = join(temp, 'output');
    writeFileSync(output, '');
    for (const buildStatus of ['0', '42']) {
      const harness = 'node() { return 1; }; build_exit="$1"; ' + branch;
      const result = spawnSync('bash', ['-ce', harness, 'build', buildStatus], {
        env: { ...process.env, GITHUB_OUTPUT: output }, encoding: 'utf8',
      });
      expect(result.status).toBe(Number(buildStatus));
      expect(readFileSync(output, 'utf8')).toBe('');
    }
    const legacy = fixture();
    const without = legacy.locales.map(({ attestation: _missing, ...inputs }) => inputs);
    expect(() => verifyEditorialExclusionCohort({ ...legacy, locales: without })).toThrow(/Missing or ambiguous/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
