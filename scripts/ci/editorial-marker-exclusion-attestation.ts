import { canonicalJson, digestDocument } from '../lib/canonical-json-digest.mjs';
import { LOCALES, validateLocaleSourceProvenance } from './locale-publish-provenance.mjs';

type Locale = 'it' | 'en' | 'de' | 'fr';
type SourceBinding = { runId: string; attempt: string; sha: string; buildId: string };
type BuildScope = SourceBinding & { locale: Locale; excluded: boolean };
type Artifact = { id: number; name: string; digest: string };
type Provenance = { locale: string; artifactName: string } & Record<string, unknown>;
type VerifiedSourceInputs = { provenance: Provenance; artifact: Artifact; provenanceArtifact: Artifact };
type UploadStep = { outcome?: string; outputs?: Record<string, unknown> } | null;
type ExclusionAttestation = {
  schemaVersion: 1;
  kind: 'editorial-marker-exclusion';
  section: 'articolisvizzera';
  build: BuildScope;
  provenanceSha256: string;
  sourceArtifact: Artifact;
  provenanceArtifact: Artifact;
};
type SourcePlan = {
  allowed: boolean;
  sourceConclusion: string;
  sourceRunId: string;
  sourceSha: string;
  buildId: string;
  tailLocales: string[];
};

function requireProof(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

function decimalIdentity(value: string): boolean {
  return /^[1-9][0-9]*$/u.test(value) && String(Number(value)) === value && Number.isSafeInteger(Number(value));
}

function validateSource(source: SourceBinding): void {
  requireProof(decimalIdentity(source.runId) && decimalIdentity(source.attempt)
    && source.sha.length === 40 && /^[0-9a-f]{40}$/u.test(source.sha)
    && source.buildId.length === 13 && /^[0-9]{13}$/u.test(source.buildId), 'Invalid editorial source binding');
}

function isLocale(value: string): value is Locale {
  return LOCALES.includes(value);
}

/** Use the environment of the actual successful SSG command. The upload step must consume its output. */
export function captureEditorialBuildScope(env: NodeJS.ProcessEnv): BuildScope {
  const {
    GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha, DEPLOY_BUILD_ID: buildId,
    BUILD_LOCALE: locale, BUILD_STAGED_PHASE: phase, ARTICOLISVIZZERA_BUILD_EMIT_SKIP: skipped,
  } = env;
  requireProof(runId && attempt && sha && buildId && locale && isLocale(locale)
    && phase === 'ssg' && (skipped === 'true' || skipped === 'false'), 'Missing or invalid SSG exclusion evidence');
  const source = { runId, attempt, sha, buildId };
  validateSource(source);
  return { ...source, locale, excluded: skipped === 'true' };
}

/** Select ID and digest together from the one successful upload step. */
export function selectEditorialArtifactUpload(
  name: string, primary: UploadStep, retry: UploadStep,
): Artifact {
  const successful = [primary, retry].filter((step) => step?.outcome === 'success');
  requireProof(successful.length === 1, 'Expected one successful editorial evidence upload');
  const outputs = successful[0]?.outputs;
  const id = outputs?.['artifact-id'];
  const rawDigest = outputs?.['artifact-digest'];
  requireProof(typeof id === 'string' && decimalIdentity(id) && typeof rawDigest === 'string',
    'Successful editorial evidence upload is missing exact artifact outputs');
  const digest = rawDigest.startsWith('sha256:') ? rawDigest : `sha256:${rawDigest}`;
  requireProof(digest.length === 71 && /^sha256:[0-9a-f]{64}$/u.test(digest), 'Invalid editorial artifact digest');
  return { id: Number(id), name, digest };
}

function exactArtifact(artifact: Artifact, expectedName: string): Artifact {
  requireProof(artifact.name === expectedName && Number.isSafeInteger(artifact.id) && artifact.id > 0
    && artifact.digest.length === 71 && /^sha256:[0-9a-f]{64}$/u.test(artifact.digest),
  'Artifact identity does not match editorial locale provenance');
  return { id: artifact.id, name: artifact.name, digest: artifact.digest };
}

/** Bind the captured build output to successful source provenance and the uploaded source root archive. */
export function createEditorialExclusionAttestation(
  build: BuildScope, { provenance, artifact, provenanceArtifact }: VerifiedSourceInputs,
): ExclusionAttestation {
  validateSource(build);
  requireProof(isLocale(build.locale) && typeof build.excluded === 'boolean', 'Invalid captured editorial scope');
  const verdict = validateLocaleSourceProvenance(provenance, {
    locale: build.locale, sourceRunId: build.runId, sourceSha: build.sha,
    expectedBuildId: build.buildId, expectedArtifactRunId: build.runId,
  });
  requireProof(verdict.valid && provenance.locale === build.locale, 'Locale source provenance did not succeed');
  requireProof(artifact.id !== provenanceArtifact.id, 'Source and provenance artifact IDs overlap');
  return {
    schemaVersion: 1, kind: 'editorial-marker-exclusion', section: 'articolisvizzera',
    build: { runId: build.runId, attempt: build.attempt, sha: build.sha, buildId: build.buildId,
      locale: build.locale, excluded: build.excluded },
    sourceArtifact: exactArtifact(artifact, provenance.artifactName),
    provenanceArtifact: exactArtifact(provenanceArtifact, `locale-publish-provenance-${build.locale}-${build.runId}`),
    provenanceSha256: digestDocument(provenance).slice(7),
  };
}

/**
 * Forgejo-only gate. Supply the authenticated source identity and the attempt output
 * forwarded alongside this exact source plan. Authenticate and download exact
 * attempt-scoped sidecars before invoking it. Legacy provenance stays readable.
 */
export function verifyEditorialExclusionCohort({
  source, sourceRunAttempt, sourcePlan, locales,
}: {
  source: SourceBinding;
  sourceRunAttempt: string;
  sourcePlan: SourcePlan;
  locales: Array<VerifiedSourceInputs & { attestation?: ExclusionAttestation }>;
}): { excludedLocales: Locale[]; evidenceSha256: string } {
  validateSource(source);
  requireProof(sourceRunAttempt === source.attempt
    && sourcePlan.allowed === true && sourcePlan.sourceConclusion === 'success'
    && sourcePlan.sourceRunId === source.runId && sourcePlan.sourceSha === source.sha
    && sourcePlan.buildId === source.buildId
    && sourcePlan.tailLocales.length === LOCALES.length
    && new Set(sourcePlan.tailLocales).size === LOCALES.length && sourcePlan.tailLocales.every(isLocale),
  'Resolver snapshot does not match the exact admitted source attempt');

  requireProof(locales.length === LOCALES.length, 'Expected exactly four exclusion sidecars');
  const ordered = LOCALES.map((locale) => {
    requireProof(isLocale(locale), 'Unexpected locale in the source contract');
    const matches = locales.filter(({ provenance }) => provenance.locale === locale);
    requireProof(matches.length === 1 && matches[0].attestation, `Missing or ambiguous editorial exclusion for ${locale}`);
    const { attestation } = matches[0];
    const { build } = attestation;
    requireProof(build.locale === locale && build.runId === source.runId && build.attempt === source.attempt
      && build.sha === source.sha && build.buildId === source.buildId,
    `Editorial exclusion belongs to a different source generation for ${locale}`);
    const expected = createEditorialExclusionAttestation(build, matches[0]);
    requireProof(canonicalJson(attestation) === canonicalJson(expected), `Editorial exclusion contradicts its source artifacts for ${locale}`);
    return expected;
  });
  requireProof(new Set(ordered.flatMap(({ sourceArtifact, provenanceArtifact }) => [sourceArtifact.id, provenanceArtifact.id])).size
    === LOCALES.length * 2,
    'Editorial exclusion artifacts overlap');
  return {
    excludedLocales: ordered.filter(({ build }) => build.excluded).map(({ build }) => build.locale),
    evidenceSha256: digestDocument({
      kind: 'editorial-marker-exclusion-cohort', source, sourcePlanSha256: digestDocument(sourcePlan), sidecars: ordered,
    }).slice(7),
  };
}
