import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'vitest';
import { canonicalJson } from '../scripts/lib/canonical-json-digest.mjs';
import {
  editorialMarkerSigningBytes, encodeEditorialMarkerEnvelope, verifyEditorialMarkerReceipts,
} from '../scripts/lib/editorial-marker-receipt-verifier.mjs';

type Role = 'receipt' | 'approval';
type Phase = 'publisher' | 'pages';
type Locale = 'it' | 'en' | 'de' | 'fr';
type Marker = { head: string; sourceSha: string };
type Overrides = { producer?: Record<string, unknown>; approver?: Record<string, unknown>; native?: Record<string, unknown> };
type Fixture = {
  admission: typeof admission;
  phase: Phase;
  targets: typeof targets;
  publicKeys: typeof publicKeys;
  now: number;
  locale: Locale | undefined;
  packets: Record<string, ReturnType<typeof packet>>;
  projection: { sourceSha: string; head?: string; locale?: string; shards?: Record<Locale, Marker> };
};

const locales: Locale[] = ['it', 'en', 'de', 'fr'];
const now = 1800000040;
const hex = (character: string, length = 40) => character.repeat(length);
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const receiptKey = generateKeyPairSync('ed25519');
const approvalKey = generateKeyPairSync('ed25519');
const publicKeys = { receipt: receiptKey.publicKey, approval: approvalKey.publicKey };
const admission = {
  sourceSha: hex('a'), sourceRunId: 234, sourceAttempt: 2,
  publisherSha: hex('b'), publisherRunId: 345, publisherAttempt: 1,
  buildId: '1800000000040', originAdmissionSha256: hex('0', 64),
  locales: Object.fromEntries(locales.map((locale) => [locale, true])),
};
const targets = Object.fromEntries(locales.map((locale, index) => [locale, {
  provider: 'forgejo', ref: 'refs/heads/main', repoId: index + 1,
  path: `fixture-owner/editorial-${locale}`,
  remote: `ssh://git@fixture.example.invalid/fixture-owner/editorial-${locale}.git`,
  deployKeySha256: hex(String(index + 1), 64),
}]));

function record(role: Role, payload: Record<string, unknown>, key = role === 'receipt' ? receiptKey.privateKey : approvalKey.privateKey) {
  const message = Buffer.from(`frontaliere-editorial-marker-v1:${role}\0${canonicalJson(payload)}`);
  return Buffer.from(canonicalJson({ payload, signature: sign(null, message, key).toString('base64url') }));
}

function packet(locale: Locale, phase: Phase, { producer, approver, native }: Overrides = {}, signer = record) {
  const { locales: _scope, ...build } = admission;
  const binding = { schemaVersion: 1, ...build, locale, phase, ...targets[locale] };
  const { repoId, path, remote, deployKeySha256 } = targets[locale];
  const receipt = {
    locale, repoId, path, remote, deployKeySha256, source: admission.sourceSha, buildId: admission.buildId,
    before: hex('c'), after: hex(String(locales.indexOf(locale) + 1)), beforeSource: hex('d'),
    changed: ['.shard-source'], releaseAuthorized: false, ...native,
  };
  const envelope = signer('receipt', { ...binding, issuedAt: now - 20, expiresAt: now + 30, receipt, ...producer });
  return {
    receipt: envelope,
    approval: signer('approval', { ...binding, issuedAt: now - 10, expiresAt: now + 20,
      receiptSha256: digest(canonicalJson(receipt)), receiptEnvelopeSha256: digest(envelope), ...approver }),
  };
}

function fixture(phase: Phase = 'pages', locale: Locale = 'it'): Fixture {
  const scope = phase === 'pages' ? locales : [locale];
  const markers = Object.fromEntries(scope.map((language) => [language, {
    head: hex(String(locales.indexOf(language) + 1)), sourceSha: admission.sourceSha,
  }])) as Record<Locale, Marker>;
  return {
    admission, phase, targets, publicKeys, now,
    packets: Object.fromEntries(scope.map((language) => [language, packet(language, phase)])),
    projection: phase === 'pages' ? { shards: markers, sourceSha: admission.sourceSha } : { ...markers[locale], locale },
    locale: phase === 'publisher' ? locale : undefined,
  };
}

test('binds full Pages projection and independently signed per-locale publisher projection', () => {
  assert.deepEqual(verifyEditorialMarkerReceipts(fixture()), { sourceSha: admission.sourceSha, locales });
  assert.deepEqual(verifyEditorialMarkerReceipts(fixture('publisher', 'fr')),
    { sourceSha: admission.sourceSha, locales: ['fr'] });
});

test('rejects a stale or mixed live projection even when the source digest matches', () => {
  const args = fixture();
  assert(args.projection.shards);
  args.projection.shards.de.head = hex('7');
  assert.throws(() => verifyEditorialMarkerReceipts(args), /approved exact tip/);
  args.projection.shards.de.head = hex('3');
  args.projection.shards.de.sourceSha = hex('e');
  assert.throws(() => verifyEditorialMarkerReceipts(args), /approved exact tip/);
  const local = fixture('publisher');
  local.projection.locale = 'IT';
  assert.throws(() => verifyEditorialMarkerReceipts(local), /approved exact tip/);
});

test('rejects wrong run, attempt, SHA and phase even in correctly signed records', () => {
  for (const changed of [
    { sourceRunId: 235 }, { sourceAttempt: 3 }, { sourceSha: hex('e') },
    { publisherRunId: 346 }, { publisherAttempt: 2 }, { publisherSha: hex('e') },
    { buildId: '1800000000050' }, { phase: 'pages' }, { locale: 'en' },
  ]) {
    for (const role of ['producer', 'approver'] as const) {
      const args = fixture('publisher');
      args.packets.it = packet('it', 'publisher', { [role]: changed });
      assert.throws(() => verifyEditorialMarkerReceipts(args), /do not match admission/);
    }
  }
});

test('rejects incomplete populations, unauthorized locale and overlapping target IDs', () => {
  const args = fixture();
  delete args.packets.fr;
  assert.throws(() => verifyEditorialMarkerReceipts(args), /packet population/);
  assert.throws(() => verifyEditorialMarkerReceipts({
    ...fixture(), admission: { ...admission, locales: { ...admission.locales, fr: false } },
  }), /not admitted/);
  assert.throws(() => verifyEditorialMarkerReceipts({
    ...fixture(), targets: { ...targets, fr: { ...targets.fr, repoId: targets.de.repoId } },
  }), /overlapping/);
});

test('rejects expired, future, overly long and unnested approvals', () => {
  for (const approver of [
    { expiresAt: now }, { issuedAt: now + 1 }, { issuedAt: now - 21 },
    { expiresAt: now + 31 },
  ]) {
    const args = fixture('publisher');
    args.packets.it = packet('it', 'publisher', { approver });
    assert.throws(() => verifyEditorialMarkerReceipts(args), /window/);
  }
  const args = fixture('publisher');
  args.packets.it = packet('it', 'publisher', { producer: { issuedAt: now - 101 } });
  assert.throws(() => verifyEditorialMarkerReceipts(args), /window/);
});

test('rejects swapped signing roles, private keys and equal public keys', () => {
  const args = fixture('publisher');
  assert.throws(() => verifyEditorialMarkerReceipts({
    ...args, publicKeys: { receipt: publicKeys.approval, approval: publicKeys.receipt },
  }), /signing role or signature/);
  assert.throws(() => verifyEditorialMarkerReceipts({
    ...args, publicKeys: { ...publicKeys, receipt: receiptKey.privateKey },
  }), /Ed25519 public keys/);
  assert.throws(() => verifyEditorialMarkerReceipts({
    ...args, publicKeys: { receipt: publicKeys.approval, approval: publicKeys.approval },
  }), /keys must be distinct/);
});

test('rejects noncanonical serialization, substituted receipt and other changed paths', () => {
  const args = fixture('publisher');
  const original = args.packets.it;
  args.packets.it = { ...original, receipt: Buffer.concat([original.receipt, Buffer.from(' ')]) };
  assert.throws(() => verifyEditorialMarkerReceipts(args), /canonical marker envelope/);
  args.packets.it = { ...original, receipt: packet('it', 'publisher', { native: { after: hex('8') } }).receipt };
  assert.throws(() => verifyEditorialMarkerReceipts(args), /receipt digest mismatch/);
  args.packets.it = packet('it', 'publisher', { native: { changed: ['.shard-source', 'index.html'] } });
  assert.throws(() => verifyEditorialMarkerReceipts(args), /native marker receipt/);
});

test('verifies production bytes signed independently by both external signer roles', () => {
  const args = fixture('publisher');
  const externalSigner: typeof record = (role, payload, key) => {
    const bytes = editorialMarkerSigningBytes(role, payload);
    return encodeEditorialMarkerEnvelope(role, payload, sign(null, bytes, key ?? (
      role === 'receipt' ? receiptKey.privateKey : approvalKey.privateKey
    )));
  };
  const production = packet('it', 'publisher', {}, externalSigner);
  assert.deepEqual(production, args.packets.it);
  args.packets.it = production;
  assert.deepEqual(verifyEditorialMarkerReceipts(args), { sourceSha: admission.sourceSha, locales: ['it'] });
  assert.throws(() => editorialMarkerSigningBytes('receipt', {}), /record fields/);

  const fixtureSigner: typeof record = (role, payload) => {
    const key = role === 'receipt' ? receiptKey.privateKey : approvalKey.privateKey;
    const bytes = Buffer.from(`frontaliere-editorial-fixture-v1:${role}\0${canonicalJson(payload)}`);
    return encodeEditorialMarkerEnvelope(role, payload, sign(null, bytes, key));
  };
  args.packets.it = packet('it', 'publisher', {}, fixtureSigner);
  assert.throws(() => verifyEditorialMarkerReceipts(args), /signing role or signature/);
});

test('requires a literal Forgejo provider and canonical SSH repository identity', () => {
  const args = fixture('publisher');
  const target = targets.it;
  for (const override of [
    { provider: 'github' },
    { path: 'Fixture-owner/editorial-it' },
    { path: 'fixture-owner/editorial-de' },
    ...[
      target.remote + '\n',
      target.remote + '?ref=main',
      target.remote.replace('git@', 'root@'),
      target.remote.replace('git@', 'git:secret@'),
      target.remote.replace('fixture-owner', '%66ixture-owner'),
      target.remote.replace('fixture-owner/', 'fixture-owner/../fixture-owner/'),
      target.remote.replace('fixture.example.invalid', 'Fixture.example.invalid'),
      target.remote.replace('fixture.example.invalid', 'fixture.example.invalid.'),
      target.remote.replace('fixture.example.invalid', 'fixture.example.invalid:22'),
      target.remote.replace('fixture.example.invalid', 'fixture.example.invalid:0'),
      target.remote.replace('fixture.example.invalid', '0x7f000001'),
    ].map((remote) => ({ remote })),
  ]) {
    assert.throws(() => verifyEditorialMarkerReceipts({
      ...args, targets: { ...targets, it: { ...target, ...override } },
    }), /target/i, JSON.stringify(override));
  }

  assert.throws(() => verifyEditorialMarkerReceipts({
    ...args, targets: { ...targets, fr: {
      ...targets.fr, path: target.path, remote: target.remote.replace('fixture.example.invalid', 'another.example.invalid'),
    } },
  }), /overlapping/);
});
