import { createHash, KeyObject, verify } from 'node:crypto';
import { canonicalJson } from './canonical-json-digest.mjs';

const LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_ENVELOPE_BYTES = 16_384;
const MAX_WINDOW_SECONDS = 120;
const BINDING_FIELDS = [
  'schemaVersion', 'originAdmissionSha256', 'sourceSha', 'sourceRunId', 'sourceAttempt',
  'publisherSha', 'publisherRunId', 'publisherAttempt', 'buildId', 'locale', 'phase',
  'provider', 'ref', 'repoId', 'path', 'remote', 'deployKeySha256', 'issuedAt', 'expiresAt',
];

function requireMatch(condition, message) {
  if (!condition) throw new Error(message);
}

function recordShape(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function markerFields(role) {
  requireMatch(role === 'receipt' || role === 'approval', 'Invalid marker signing role');
  return role === 'receipt'
    ? [...BINDING_FIELDS, 'receipt']
    : [...BINDING_FIELDS, 'receiptSha256', 'receiptEnvelopeSha256'];
}

/**
 * Encode the versioned production message for an external, authorized signer.
 * The signer independently establishes authorization before signing these bytes.
 */
export function editorialMarkerSigningBytes(role, payload) {
  requireMatch(recordShape(payload, markerFields(role)), 'Invalid marker record fields');
  return Buffer.from(`frontaliere-editorial-marker-v1:${role}\0${canonicalJson(payload)}`);
}

/** Serialize an externally produced Ed25519 signature and its signed payload. */
export function encodeEditorialMarkerEnvelope(role, payload, signature) {
  editorialMarkerSigningBytes(role, payload);
  requireMatch(Buffer.isBuffer(signature) && signature.length === 64, 'Expected an Ed25519 signature');
  const bytes = Buffer.from(canonicalJson({ payload, signature: signature.toString('base64url') }));
  requireMatch(bytes.length <= MAX_ENVELOPE_BYTES, 'Invalid marker envelope size');
  return bytes;
}

function verifyEnvelope(bytes, key, role) {
  requireMatch(Buffer.isBuffer(bytes) && bytes.length <= MAX_ENVELOPE_BYTES, 'Invalid marker envelope size');
  const envelope = JSON.parse(bytes.toString('utf8'));
  requireMatch(recordShape(envelope, ['payload', 'signature'])
    && Buffer.from(canonicalJson(envelope)).equals(bytes)
    && typeof envelope.signature === 'string' && /^[A-Za-z0-9_-]{86}$/.test(envelope.signature),
  'Invalid canonical marker envelope');
  const signature = Buffer.from(envelope.signature, 'base64url');
  const message = editorialMarkerSigningBytes(role, envelope.payload);
  requireMatch(signature.toString('base64url') === envelope.signature
    && verify(null, message, key, signature), 'Invalid marker signing role or signature');
  return envelope.payload;
}

function checkWindow(record, now) {
  return Number.isSafeInteger(record.issuedAt) && Number.isSafeInteger(record.expiresAt)
    && record.issuedAt > 0 && record.issuedAt <= now && now < record.expiresAt
    && record.expiresAt - record.issuedAt <= MAX_WINDOW_SECONDS;
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isDigest(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function validateTarget(target) {
  if (!(recordShape(target, ['provider', 'ref', 'repoId', 'path', 'remote', 'deployKeySha256'])
    && target.provider === 'forgejo' && target.ref === 'refs/heads/main' && positiveInteger(target.repoId)
    && typeof target.path === 'string' && /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/.test(target.path)
    && typeof target.remote === 'string' && target.remote.length <= 512
    && isDigest(target.deployKeySha256, HEX64))) return false;

  // Require an exact SSH authority and the same canonical owner/repo pair.
  const remote = /^ssh:\/\/git@([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?\/([a-z0-9_.-]+\/[a-z0-9_.-]+)\.git$/.exec(target.remote);
  if (!remote || remote[0] !== target.remote || remote[3] !== target.path) return false;
  const [, host, port] = remote;
  if (port !== undefined && (Number(port) === 22 || Number(port) > 65_535)) return false;
  const canonicalHost = URL.parse(`http://${host}`);
  return canonicalHost !== null && canonicalHost.hostname === host && !host.endsWith('.')
    && host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

export function validateEditorialMarkerTargets(targets) {
  requireMatch(recordShape(targets, LOCALES) && Object.values(targets).every(validateTarget)
    && ['repoId', 'path', 'remote', 'deployKeySha256'].every((key) =>
      new Set(Object.values(targets).map((target) => target[key])).size === LOCALES.length),
  'Invalid or overlapping marker target bindings');
  return true;
}

function verifyPacket(packet, binding, keys, now) {
  requireMatch(recordShape(packet, ['receipt', 'approval']), 'Invalid marker packet');
  const receipt = verifyEnvelope(packet.receipt, keys.receipt, 'receipt');
  const approval = verifyEnvelope(packet.approval, keys.approval, 'approval');
  requireMatch(Object.entries(binding).every(([key, value]) => receipt[key] === value && approval[key] === value),
    'Marker receipt and approval do not match admission');
  requireMatch(checkWindow(receipt, now) && checkWindow(approval, now)
    && receipt.issuedAt <= approval.issuedAt && approval.expiresAt <= receipt.expiresAt,
  'Invalid marker receipt or approval window');
  requireMatch(approval.receiptEnvelopeSha256 === digest(packet.receipt)
    && approval.receiptSha256 === digest(canonicalJson(receipt.receipt)), 'Marker receipt digest mismatch');

  const native = receipt.receipt;
  const { locale, repoId, path, remote, deployKeySha256, sourceSha, buildId } = binding;
  requireMatch(recordShape(native, ['locale', 'repoId', 'path', 'remote', 'deployKeySha256',
    'source', 'buildId', 'before', 'after', 'beforeSource', 'changed', 'releaseAuthorized'])
    && native.locale === locale && native.repoId === repoId && native.path === path && native.remote === remote
    && native.deployKeySha256 === deployKeySha256 && native.source === sourceSha
    && native.buildId === buildId && native.releaseAuthorized === false
    && isDigest(native.before, HEX40) && isDigest(native.after, HEX40)
    && isDigest(native.beforeSource, HEX40) && native.before !== native.after && native.beforeSource !== native.source
    && Array.isArray(native.changed) && native.changed.length === 1 && native.changed[0] === '.shard-source',
  'Invalid native marker receipt');
  return native.after;
}

/**
 * Verify signed receipts and a fresh authenticated marker projection at the
 * caller's current Unix time in seconds. Admission, target bindings and the
 * two public keys must be independently trusted inputs. This module performs
 * no discovery, signature issuance, OIDC authentication or publication.
 *
 * The publisher accepts one admitted locale per call. Pages requires the
 * complete four-locale population and a single coherent aggregate projection.
 * Call after retrieving the live projection and again for any deployment retry.
 */
export function verifyEditorialMarkerReceipts({
  admission, targets, packets, publicKeys, phase, projection, locale, now,
}) {
  requireMatch(phase === 'publisher' || phase === 'pages', 'Invalid marker phase');
  requireMatch(positiveInteger(now) && positiveInteger(admission?.sourceRunId)
    && positiveInteger(admission?.sourceAttempt) && positiveInteger(admission?.publisherRunId)
    && positiveInteger(admission?.publisherAttempt) && isDigest(admission?.sourceSha, HEX40)
    && isDigest(admission?.publisherSha, HEX40) && isDigest(admission?.originAdmissionSha256, HEX64)
    && isDigest(admission?.buildId, /^[0-9]{13}$/), 'Invalid marker admission');
  requireMatch(recordShape(publicKeys, ['receipt', 'approval'])
    && Object.values(publicKeys).every((key) => key instanceof KeyObject
      && key.type === 'public' && key.asymmetricKeyType === 'ed25519'), 'Expected two Ed25519 public keys');
  requireMatch(!publicKeys.receipt.export({ type: 'spki', format: 'der' })
    .equals(publicKeys.approval.export({ type: 'spki', format: 'der' })), 'Marker signing keys must be distinct');

  requireMatch(phase === 'pages' ? locale === undefined : LOCALES.includes(locale), 'Invalid requested marker locale');
  const locales = phase === 'pages' ? LOCALES : [locale];
  requireMatch(recordShape(admission.locales, LOCALES)
    && locales.every((language) => admission.locales[language] === true), 'Marker locale is not admitted');
  validateEditorialMarkerTargets(targets);
  requireMatch(recordShape(packets, locales), 'Invalid marker packet population');

  if (phase === 'pages') {
    requireMatch(recordShape(projection, ['shards', 'sourceSha']) && projection.sourceSha === admission.sourceSha
      && recordShape(projection.shards, LOCALES), 'Invalid aggregate marker projection');
  }
  const { originAdmissionSha256, sourceSha, sourceRunId, sourceAttempt,
    publisherSha, publisherRunId, publisherAttempt, buildId } = admission;
  for (const language of locales) {
    const head = verifyPacket(packets[language], {
      schemaVersion: 1, originAdmissionSha256, sourceSha, sourceRunId, sourceAttempt,
      publisherSha, publisherRunId, publisherAttempt, buildId, locale: language, phase, ...targets[language],
    }, publicKeys, now);
    const marker = phase === 'pages' ? projection.shards[language] : projection;
    const markerKeys = phase === 'pages' ? ['head', 'sourceSha'] : ['head', 'sourceSha', 'locale'];
    requireMatch(recordShape(marker, markerKeys) && marker.sourceSha === sourceSha && marker.head === head
      && (phase === 'pages' || marker.locale === language), 'Live marker does not match approved exact tip');
  }
  return { sourceSha, locales: [...locales] };
}
