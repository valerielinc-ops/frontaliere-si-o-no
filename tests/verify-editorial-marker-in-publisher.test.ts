import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import {
  validateEditorialMarkerConfiguration, verifyEditorialMarkerInPublisher,
} from '../scripts/ci/verify-editorial-marker-in-publisher';
import { resolveEditorialMarkerOriginAdmission } from '../scripts/ci/editorial-marker-origin-admission';
import { canonicalJson } from '../scripts/lib/canonical-json-digest.mjs';
import { bindNativeEditorialReceipt } from '../scripts/lib/editorial-marker-native-receipt.mjs';
import {
  editorialMarkerSigningBytes, encodeEditorialMarkerEnvelope,
} from '../scripts/lib/editorial-marker-receipt-verifier.mjs';

const repository = 'valerielinc-ops/frontaliere-si-o-no';
const locales = ['it', 'en', 'de', 'fr'] as const;
type Locale = typeof locales[number];
type Phase = 'publisher' | 'pages';
const now = Math.floor(Date.now() / 1000);
const keys = { receipt: generateKeyPairSync('ed25519'), approval: generateKeyPairSync('ed25519') };
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const targets = Object.fromEntries(locales.map((locale, index) => {
  const path = `fixture-owner/frontaliere-articolisvizzera-${locale}`;
  return [locale, {
    provider: 'forgejo', ref: 'refs/heads/main', repoId: index + 1,
    remote: `ssh://git@fixture.example.invalid/${path}.git`, path, deployKeySha256: String(index + 1).repeat(64),
  }];
}));
const origin = {
  originAdmissionSha256: 'c'.repeat(64), sourceSha: 'a'.repeat(40), sourceRunId: 111, sourceAttempt: 2,
  publisherSha: 'b'.repeat(40), publisherRunId: 222, publisherAttempt: 3,
  buildId: String(now * 1000), locales: Object.fromEntries(locales.map((locale) => [locale, true as const])),
};
const sourcePlan = {
  sourceRunId: '111', sourceSha: origin.sourceSha, sourceConclusion: 'success', buildId: origin.buildId,
  allowed: true, mode: 'partial', healthyLocales: [], tailLocales: [...locales], staleLocales: [...locales],
};
const publicKeyEnv = Object.fromEntries(
  Object.entries(keys).map(([role, key]) => [role, key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')]),
);
const env = {
  GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: repository,
  GITHUB_REPOSITORY_ID: '1155425496', GITHUB_REPOSITORY_OWNER_ID: '260919838', GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: `${repository}/.github/workflows/deploy-publish.yml@refs/heads/main`,
  GITHUB_SHA: origin.publisherSha, GITHUB_WORKFLOW_SHA: origin.publisherSha, GITHUB_RUN_ID: '222', GITHUB_RUN_ATTEMPT: '3',
  SOURCE_RUN_ID: '111', SOURCE_RUN_ATTEMPT: '2', SOURCE_SHA: origin.sourceSha, DEPLOY_BUILD_ID: origin.buildId,
  EDITORIAL_MARKER_PUBLIC_KEYS: JSON.stringify(publicKeyEnv), EDITORIAL_MARKER_TARGETS: JSON.stringify(targets),
};
const shards = Object.fromEntries(locales.map((locale, index) => [
  locale, { head: String(index + 1).repeat(40), sourceSha: origin.sourceSha },
]));

function packet(locale: Locale, phase: Phase, expiresAt = now + 20) {
  const target = targets[locale];
  const { path, remote, repoId, deployKeySha256 } = target;
  const native = {
    before: 'd'.repeat(40), beforeSource: 'f'.repeat(40), after: shards[locale].head, path, remote, repoId,
    locale, source: origin.sourceSha, buildId: origin.buildId, deployKeySha256, releaseAuthorized: false,
    changed: ['.shard-source'],
  };
  const nativeBytes = Buffer.from(canonicalJson(native));
  const { locales: _scope, ...identity } = origin;
  const transaction = { ...identity, ...target, locale, nativeReceiptSha256: sha(nativeBytes) };
  const { payload, signingBytes } = bindNativeEditorialReceipt({
    admission: origin, target, transaction, nativeBytes, locale, phase, issuedAt: now - 10, expiresAt,
  });
  const receipt = encodeEditorialMarkerEnvelope('receipt', payload, sign(null, signingBytes, keys.receipt.privateKey));
  const { receipt: _native, ...binding } = payload;
  const approved = { ...binding, issuedAt: now - 5,
    receiptSha256: sha(nativeBytes), receiptEnvelopeSha256: sha(receipt) };
  return { receipt, approval: encodeEditorialMarkerEnvelope('approval', approved,
    sign(null, editorialMarkerSigningBytes('approval', approved), keys.approval.privateKey)) };
}

function resolveFixture() {
  return vi.fn<typeof resolveEditorialMarkerOriginAdmission>(async () => ({
    origin, sourcePlan, sourcePlanRunAttempt: '2', cohortSha256: 'e'.repeat(64), releaseAuthorized: false as const,
    bindNativeReceipt: (request) => bindNativeEditorialReceipt({ ...request, admission: origin }),
  }));
}

test('configuration preflight validates the distinct keys and exact Forgejo target roster offline', () => {
  expect(validateEditorialMarkerConfiguration(env)).toBe(true);
  expect(() => validateEditorialMarkerConfiguration({
    ...env,
    EDITORIAL_MARKER_PUBLIC_KEYS: JSON.stringify({ receipt: publicKeyEnv.receipt, approval: publicKeyEnv.receipt }),
  })).toThrow(/must be distinct/u);
  const duplicateRepoId = structuredClone(targets);
  duplicateRepoId.de.repoId = duplicateRepoId.en.repoId;
  expect(() => validateEditorialMarkerConfiguration({
    ...env, EDITORIAL_MARKER_TARGETS: JSON.stringify(duplicateRepoId),
  })).toThrow(/overlapping marker target bindings/u);
});

test.each([
  ['finalize-it-publish', 'it'], ['publish-nonit-shards', 'en'], ['publish-nonit-shards', 'de'],
  ['publish-nonit-shards', 'fr'],
] as const)('checks only the selected %s locale %s', async (job, locale) => {
  const resolveOrigin = resolveFixture();
  const fetchMarker = vi.fn(async () => ({
    projection: { ...shards[locale], locale }, packets: { [locale]: packet(locale, 'publisher') },
  }));
  expect(await verifyEditorialMarkerInPublisher({ ...env, GITHUB_JOB: job, BUILD_LOCALE: locale }, { resolveOrigin, fetchMarker }))
    .toEqual({ sourceSha: origin.sourceSha, locales: [locale] });
  expect(fetchMarker.mock.calls).toHaveLength(1);
  expect(fetchMarker).toHaveBeenCalledWith({ phase: 'publisher', locale }, { env: { ...env, GITHUB_JOB: job, BUILD_LOCALE: locale } });
  expect(resolveOrigin).toHaveBeenCalledWith({
    source: { id: 111, attempt: 2, sha: origin.sourceSha }, publisher: { id: 222, attempt: 3, sha: origin.publisherSha },
  });
});

test('Pages rechecks aggregate projection and expiry on each call', async () => {
  const resolveOrigin = resolveFixture();
  const fetchMarker = vi.fn(async () => ({
    projection: { sourceSha: origin.sourceSha, shards },
    packets: Object.fromEntries(locales.map((locale) => [locale, packet(locale, 'pages')])),
  }));
  const slot = { ...env, GITHUB_JOB: 'deploy' };
  expect(await verifyEditorialMarkerInPublisher(slot, { resolveOrigin, fetchMarker }))
    .toEqual({ sourceSha: origin.sourceSha, locales });
  fetchMarker.mockResolvedValueOnce({
    projection: { sourceSha: origin.sourceSha, shards },
    packets: Object.fromEntries(locales.map((locale) => [locale, packet(locale, 'pages', now - 1)])),
  });
  await expect(verifyEditorialMarkerInPublisher(slot, { resolveOrigin, fetchMarker })).rejects.toThrow(/window/);
  expect(fetchMarker).toHaveBeenCalledTimes(2);
  expect(fetchMarker).toHaveBeenLastCalledWith({ phase: 'pages', locale: undefined }, { env: slot });
});

test('same-phase visibility cannot substitute a different matrix locale', async () => {
  const fetchMarker = vi.fn(async () => ({
    projection: { ...shards.fr, locale: 'fr' }, packets: { fr: packet('fr', 'publisher') },
  }));
  await expect(verifyEditorialMarkerInPublisher({ ...env, GITHUB_JOB: 'publish-nonit-shards', BUILD_LOCALE: 'en' },
    { resolveOrigin: resolveFixture(), fetchMarker })).rejects.toThrow(/packet population/);
});

test('rejects unrelated job identity, private or duplicate issuer key, and stale attempt before packet fetch', async () => {
  const resolveOrigin = resolveFixture();
  const fetchMarker = vi.fn();
  const job = { ...env, GITHUB_JOB: 'publish-nonit-shards', BUILD_LOCALE: 'en' };
  for (const changed of [
    { GITHUB_JOB: 'probe' }, { BUILD_LOCALE: 'it' }, { GITHUB_WORKFLOW_SHA: 'f'.repeat(40) },
    { EDITORIAL_MARKER_PUBLIC_KEYS: JSON.stringify({ receipt: publicKeyEnv.receipt, approval: publicKeyEnv.receipt }) },
    { EDITORIAL_MARKER_PUBLIC_KEYS: JSON.stringify({ ...publicKeyEnv,
      receipt: keys.receipt.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    }) },
  ]) {
    await expect(verifyEditorialMarkerInPublisher({ ...job, ...changed }, { resolveOrigin, fetchMarker })).rejects.toThrow();
  }
  expect(resolveOrigin).not.toHaveBeenCalled();
  await expect(verifyEditorialMarkerInPublisher({ ...job, SOURCE_RUN_ATTEMPT: '3' }, { resolveOrigin, fetchMarker }))
    .rejects.toThrow(/differs from the protected job context/);
  expect(fetchMarker).not.toHaveBeenCalled();
});

test('CLI exits with a scoped hold when an issuer public key is unavailable', () => {
  const script = fileURLToPath(new URL('../scripts/ci/verify-editorial-marker-in-publisher.ts', import.meta.url));
  const result = spawnSync(process.execPath, ['--experimental-strip-types', script], {
    env: { ...process.env, ...env, GITHUB_JOB: 'deploy', EDITORIAL_MARKER_PUBLIC_KEYS: 'opaque-test-placeholder' },
    encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain('Editorial marker hold:');
  expect(result.stderr).not.toContain('opaque-test-placeholder');
});
