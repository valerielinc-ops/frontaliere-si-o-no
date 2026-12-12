import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createLocalePublishProvenance, PUBLISH_CONTRACT_VERSION } from '../scripts/ci/locale-publish-provenance.mjs';
import { resolveLocalePublishPlan, requiredPublisherSourceArtifacts } from '../scripts/ci/resolve-locale-publish-plan.mjs';
import { resolveNonItPublishPlan } from '../scripts/ci/resolve-nonit-publish-plan.mjs';
import { canonicalJson } from '../scripts/lib/canonical-json-digest.mjs';
import {
  editorialMarkerSigningBytes, encodeEditorialMarkerEnvelope,
} from '../scripts/lib/editorial-marker-receipt-verifier.mjs';
import { verifyExcludedEditorialMarkers } from '../scripts/lib/editorial-marker-publisher-adapter.mjs';

const locales = ['it', 'en', 'de', 'fr'] as const;
type Locale = typeof locales[number];
type Phase = 'publisher' | 'pages';
const now = Math.floor(Date.now() / 1000);
const origin = {
  sourceRunId: 234, sourceAttempt: 2, sourceSha: 'a'.repeat(40),
  publisherRunId: 345, publisherAttempt: 2, publisherSha: 'b'.repeat(40),
  buildId: String(now * 1000), originAdmissionSha256: 'c'.repeat(64),
};
const sourcePlanRunAttempt: string = '2';
const keys = { receipt: generateKeyPairSync('ed25519'), approval: generateKeyPairSync('ed25519') };
const publicKeys = { receipt: keys.receipt.publicKey, approval: keys.approval.publicKey };
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const targets = Object.fromEntries(locales.map((locale, index) => {
  const path = `fixture-owner/frontaliere-articolisvizzera-${locale}`;
  return [locale, {
    provider: 'forgejo', ref: 'refs/heads/main', repoId: index + 1, path,
    remote: `ssh://git@fixture.example.invalid/${path}.git`,
    deployKeySha256: String(index + 1).repeat(64),
  }];
}));
const shards = Object.fromEntries(locales.map((locale, index) => [
  locale, { sourceSha: origin.sourceSha, head: String(index + 1).repeat(40) },
]));

function resolverFixture(missing?: Locale) {
  const distDir = mkdtempSync(join(tmpdir(), 'editorial-marker-publisher-'));
  try {
    writeFileSync(join(distDir, 'build-id.txt'), origin.buildId);
    const sourceRunId = String(origin.sourceRunId);
    const sourceSha = origin.sourceSha;
    const jobs = { jobs: [
      ...['validate production promotion trigger', 'matrix-setup', 'prep'].map((name) => ({ name, conclusion: 'success' })),
      ...locales.map((locale) => ({ name: `build-locale (${locale})`, conclusion: 'success' })),
    ] };
    const provenance = locales.filter((locale) => locale !== missing).map((locale) => ({
      file: `${locale}.json`,
      manifest: createLocalePublishProvenance({
        locale, sourceRunId, sourceSha, artifactRunId: sourceRunId, deployBuildId: origin.buildId,
        distDir, runnerTemp: distDir, publishContractVersion: PUBLISH_CONTRACT_VERSION,
        outcomes: { build: 'success', validate: 'success', sourceArtifact: 'success' },
      }),
    }));
    const sourceArtifacts = { artifacts: requiredPublisherSourceArtifacts(sourceRunId).map((name) => ({ name })) };
    return resolveLocalePublishPlan({
      runConclusion: 'success', sourceRunId, sourceSha, jobs, provenance, sourceArtifacts,
    });
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
}

function signedPacket(locale: Locale, phase: Phase, sourceAttempt = origin.sourceAttempt) {
  const binding = { schemaVersion: 1, ...origin, ...targets[locale], sourceAttempt, locale, phase };
  const { repoId, path, remote, deployKeySha256 } = targets[locale];
  const receipt = {
    locale, repoId, path, remote, deployKeySha256, source: origin.sourceSha, buildId: origin.buildId,
    before: 'e'.repeat(40), after: shards[locale].head, beforeSource: 'f'.repeat(40),
    changed: ['.shard-source'], releaseAuthorized: false,
  };
  const encode = (role: 'receipt' | 'approval', payload: Record<string, unknown>) =>
    encodeEditorialMarkerEnvelope(role, payload,
      sign(null, editorialMarkerSigningBytes(role, payload), keys[role].privateKey));
  const receiptEnvelope = encode('receipt', { ...binding, issuedAt: now - 10, expiresAt: now + 20, receipt });
  return {
    receipt: receiptEnvelope,
    approval: encode('approval', {
      ...binding, issuedAt: now - 5, expiresAt: now + 10,
      receiptSha256: digest(canonicalJson(receipt)), receiptEnvelopeSha256: digest(receiptEnvelope),
    }),
  };
}

function fixture(phase: Phase, language: Locale = 'it') {
  const scope = phase === 'publisher' ? [language] : locales;
  return {
    section: 'articolisvizzera', emissionSkipped: true,
    origin, sourcePlan: resolverFixture(), sourcePlanRunAttempt, targets, publicKeys, phase, now,
    locale: phase === 'publisher' ? language : undefined,
    packets: Object.fromEntries(scope.map((locale) => [locale, signedPacket(locale, phase)])),
    projection: phase === 'publisher'
      ? { locale: language, ...shards[language] }
      : { sourceSha: origin.sourceSha, shards },
  };
}

test('admits each marker on a real deferred source handoff without changing downstream partial payload fallback', () => {
  for (const locale of locales) {
    const input = fixture('publisher', locale);
    expect(input.sourcePlan).toMatchObject({ allowed: true, mode: 'partial', healthyLocales: [], tailLocales: locales });
    expect(verifyExcludedEditorialMarkers(input)).toEqual({ sourceSha: origin.sourceSha, locales: [locale] });
  }
  const terminalPlan = resolveNonItPublishPlan({
    sourceHealthyLocales: [], sourceStaleLocales: [...locales], durablePublishedLocales: ['it', 'en', 'de'],
    tailLocales: [...locales], sourceRunId: String(origin.sourceRunId), sourceSha: origin.sourceSha,
    expectedBuildId: origin.buildId, artifactRunId: String(origin.publisherRunId),
  });
  expect(terminalPlan).toMatchObject({ allowed: true, staleLocales: ['fr'] });
  expect(verifyExcludedEditorialMarkers(fixture('pages'))).toEqual({ sourceSha: origin.sourceSha, locales });
});

test('rejects missing source provenance, ambiguous locales, and origin identity skew', () => {
  const input = fixture('publisher');
  expect(resolverFixture('fr').allowed).toBe(false);
  expect(() => verifyExcludedEditorialMarkers({ ...input, sourcePlan: resolverFixture('fr') })).toThrow(/origin admission/);
  expect(() => verifyExcludedEditorialMarkers({
    ...input, sourcePlan: { ...input.sourcePlan, tailLocales: ['it', 'en', 'de', 'de'] },
  })).toThrow(/Duplicate/);
  expect(() => verifyExcludedEditorialMarkers({
    ...input, sourcePlan: { ...input.sourcePlan, healthyLocales: ['fr'] },
  })).toThrow(/unambiguous/);
  for (const skew of [{ sourceRunId: 73 }, { sourceSha: '9'.repeat(40) }, { buildId: '1000000000000' }]) {
    expect(() => verifyExcludedEditorialMarkers({ ...input, origin: { ...origin, ...skew } })).toThrow(/origin admission/);
  }
});

test('requires all four Pages marks and excludes neighboring heartbeat targets and ordinary emission', () => {
  const input = fixture('pages');
  const { fr: _fr, ...incomplete } = input.packets;
  expect(() => verifyExcludedEditorialMarkers({ ...input, packets: incomplete })).toThrow(/packet population/);
  expect(() => verifyExcludedEditorialMarkers({
    ...input, projection: { sourceSha: origin.sourceSha, shards: { ...shards, fr: { ...shards.fr, head: '9'.repeat(40) } } },
  })).toThrow(/approved exact tip/);
  expect(() => verifyExcludedEditorialMarkers({ ...input, emissionSkipped: false })).toThrow(/excluded/);
  expect(() => verifyExcludedEditorialMarkers({
    ...input, targets: { ...targets, it: { ...targets.it, path: 'fixture-owner/frontaliere-zurigo-it' } },
  })).toThrow(/shard target/);
});

test.each(['publisher', 'pages'] as const)('rejects a valid stale source-attempt signature in %s', (phase) => {
  const input = fixture(phase);
  const staleAttempt = 1;
  const scope = phase === 'publisher' ? ['it'] as const : locales;
  const packets = Object.fromEntries(scope.map((locale) => [locale, signedPacket(locale, phase, staleAttempt)]));
  const staleOrigin = { ...origin, sourceAttempt: staleAttempt };

  // The same records are valid against an authenticated snapshot of the old attempt.
  expect(verifyExcludedEditorialMarkers({
    ...input, origin: staleOrigin, sourcePlanRunAttempt: '1', packets,
  })).toEqual({ sourceSha: origin.sourceSha, locales: scope });
  expect(() => verifyExcludedEditorialMarkers({
    ...input, origin: staleOrigin, packets,
  })).toThrow(/plan attempt does not match authenticated origin/);
  expect(() => verifyExcludedEditorialMarkers({
    ...input, packets,
  })).toThrow(/do not match admission/);
  for (const invalid of ['', '02', '2 ', '2\n', '9007199254740992']) {
    expect(() => verifyExcludedEditorialMarkers({
      ...input, sourcePlanRunAttempt: invalid,
    })).toThrow(/plan attempt does not match authenticated origin/);
  }
});
